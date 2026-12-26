#!/bin/sh
# Builds the website and the User Guide into _site/. Needs Node and mdBook (https://rust-lang.github.io/mdBook/).
set -eu
cd "$(dirname "$0")/.."
rm -rf _site
cp -R website _site
mdbook build guide --dest-dir "$PWD/_site/guide"
node scripts/site-meta.mjs
touch _site/.nojekyll
