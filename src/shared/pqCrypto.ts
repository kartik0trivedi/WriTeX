import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from 'node:crypto'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

const PROTOCOL_INFO = Buffer.from('writex-live-pq-v1', 'utf8')
const GCM_TAG_LEN = 16

export interface HostHelloPayload {
  salt: string // base64
  hostX25519Pub: string // base64 SPKI DER
  hostMlKemPub: string // base64 1184-byte ML-KEM-768 public key
}

export interface HostHandshakeState {
  hello: HostHelloPayload
  privateX25519: KeyObject
  secretMlKem: Uint8Array
  salt: Buffer
}

export interface GuestHandshakeOutput {
  guestX25519Pub: string // base64 SPKI DER
  mlkemCipherText: string // base64 1088-byte ML-KEM-768 ciphertext
  channel: PqChannel
}

export interface EncryptedFrame {
  type: 'enc'
  seq: number
  ct: string // base64(ciphertext || 16-byte GCM tag)
}

function buildNonce(dirByte: number, seq: number): Buffer {
  const nonce = Buffer.alloc(12)
  nonce[0] = dirByte
  nonce.writeBigUInt64BE(BigInt(seq), 4)
  return nonce
}

function deriveDirectionalKeys(
  pskToken: string,
  x25519Shared: Buffer,
  mlkemShared: Uint8Array,
  salt: Buffer
): { hostToGuest: Buffer; guestToHost: Buffer } {
  const pskBytes = Buffer.from(pskToken, 'utf8')
  const ikm = Buffer.concat([pskBytes, x25519Shared, Buffer.from(mlkemShared)])
  try {
    const derived = Buffer.from(hkdfSync('sha256', ikm, salt, PROTOCOL_INFO, 64))
    return {
      hostToGuest: Buffer.from(derived.subarray(0, 32)),
      guestToHost: Buffer.from(derived.subarray(32, 64)),
    }
  } finally {
    ikm.fill(0)
    pskBytes.fill(0)
    x25519Shared.fill(0)
    mlkemShared.fill(0)
  }
}

/**
 * Directional AES-256-GCM encrypted channel with strict monotonic anti-replay nonces.
 */
export class PqChannel {
  private sendSeq = 0
  private recvSeq = 0
  private destroyed = false

  constructor(
    private readonly sendKey: Buffer,
    private readonly recvKey: Buffer,
    private readonly sendDirByte: number,
    private readonly recvDirByte: number
  ) {}

  encryptJson(payload: Record<string, unknown>): EncryptedFrame {
    if (this.destroyed) throw new Error('PQ channel is closed')
    const seq = this.sendSeq++
    const nonce = buildNonce(this.sendDirByte, seq)
    const aad = Buffer.from(`writex-live-pq-v1:${this.sendDirByte}:${seq}`, 'utf8')
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')

    const cipher = createCipheriv('aes-256-gcm', this.sendKey, nonce)
    cipher.setAAD(aad)
    const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      type: 'enc',
      seq,
      ct: Buffer.concat([enc, tag]).toString('base64'),
    }
  }

  decryptJson(frame: EncryptedFrame): Record<string, unknown> {
    if (this.destroyed) throw new Error('PQ channel is closed')
    if (frame.type !== 'enc' || typeof frame.seq !== 'number' || typeof frame.ct !== 'string') {
      throw new Error('Malformed encrypted frame')
    }
    if (frame.seq !== this.recvSeq) {
      throw new Error(`Replay or out-of-order frame (expected seq ${this.recvSeq}, got ${frame.seq})`)
    }
    const raw = Buffer.from(frame.ct, 'base64')
    if (raw.length < GCM_TAG_LEN) {
      throw new Error('Truncated ciphertext')
    }
    const ciphertext = raw.subarray(0, raw.length - GCM_TAG_LEN)
    const tag = raw.subarray(raw.length - GCM_TAG_LEN)

    const nonce = buildNonce(this.recvDirByte, frame.seq)
    const aad = Buffer.from(`writex-live-pq-v1:${this.recvDirByte}:${frame.seq}`, 'utf8')
    const decipher = createDecipheriv('aes-256-gcm', this.recvKey, nonce)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    this.recvSeq++
    return JSON.parse(plain.toString('utf8')) as Record<string, unknown>
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.sendKey.fill(0)
    this.recvKey.fill(0)
  }
}

/**
 * Step 1 (Host): generates ephemeral per-connection X25519 + ML-KEM-768 keypairs and salt.
 */
export function createHostHandshake(): HostHandshakeState {
  const x25519 = generateKeyPairSync('x25519')
  const mlkem = ml_kem768.keygen()
  const salt = randomBytes(16)
  const pubDer = x25519.publicKey.export({ format: 'der', type: 'spki' })

  return {
    hello: {
      salt: salt.toString('base64'),
      hostX25519Pub: Buffer.from(pubDer).toString('base64'),
      hostMlKemPub: Buffer.from(mlkem.publicKey).toString('base64'),
    },
    privateX25519: x25519.privateKey,
    secretMlKem: mlkem.secretKey,
    salt,
  }
}

/**
 * Step 2 (Guest): encapsulates ML-KEM-768 + performs X25519 ECDH and derives directional AES-256-GCM keys.
 */
export function completeGuestHandshake(
  hostHello: HostHelloPayload,
  pskToken: string
): GuestHandshakeOutput {
  const salt = Buffer.from(hostHello.salt, 'base64')
  const hostX25519Pub = createPublicKey({
    key: Buffer.from(hostHello.hostX25519Pub, 'base64'),
    format: 'der',
    type: 'spki',
  })
  const hostMlKemPub = new Uint8Array(Buffer.from(hostHello.hostMlKemPub, 'base64'))

  const guestX25519 = generateKeyPairSync('x25519')
  const x25519Shared = diffieHellman({
    privateKey: guestX25519.privateKey,
    publicKey: hostX25519Pub,
  })
  const { cipherText, sharedSecret: mlkemShared } = ml_kem768.encapsulate(hostMlKemPub)

  const { hostToGuest, guestToHost } = deriveDirectionalKeys(
    pskToken,
    x25519Shared,
    mlkemShared,
    salt
  )
  const guestPubDer = guestX25519.publicKey.export({ format: 'der', type: 'spki' })

  return {
    guestX25519Pub: Buffer.from(guestPubDer).toString('base64'),
    mlkemCipherText: Buffer.from(cipherText).toString('base64'),
    channel: new PqChannel(guestToHost, hostToGuest, 2, 1),
  }
}

/**
 * Step 3 (Host): decapsulates ML-KEM-768 + performs X25519 ECDH, zeroes ephemeral secret key,
 * and returns the matching directional AES-256-GCM channel.
 */
export function completeHostHandshake(
  hostState: HostHandshakeState,
  guestX25519PubBase64: string,
  mlkemCipherTextBase64: string,
  pskToken: string
): PqChannel {
  try {
    const guestX25519Pub = createPublicKey({
      key: Buffer.from(guestX25519PubBase64, 'base64'),
      format: 'der',
      type: 'spki',
    })
    const x25519Shared = diffieHellman({
      privateKey: hostState.privateX25519,
      publicKey: guestX25519Pub,
    })
    const cipherText = new Uint8Array(Buffer.from(mlkemCipherTextBase64, 'base64'))
    const mlkemShared = ml_kem768.decapsulate(cipherText, hostState.secretMlKem)

    const { hostToGuest, guestToHost } = deriveDirectionalKeys(
      pskToken,
      x25519Shared,
      mlkemShared,
      hostState.salt
    )
    return new PqChannel(hostToGuest, guestToHost, 1, 2)
  } finally {
    hostState.secretMlKem.fill(0)
  }
}
