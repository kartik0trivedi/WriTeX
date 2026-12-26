#!/bin/sh
# Builds the website and the book into _site/. Needs mdBook (https://rust-lang.github.io/mdBook/).
set -eu
cd "$(dirname "$0")/.."
rm -rf _site
cp -R website _site
mdbook build book --dest-dir "$PWD/_site/book"
touch _site/.nojekyll
