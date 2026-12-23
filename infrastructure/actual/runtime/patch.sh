#!/bin/sh
replace_package() {
  path="$1/$2"
  test -d "$path" && test ! -L "$path" || exit 1
  node -e 'const p=require(process.argv[1]); if(p.name!==process.argv[2] || p.version!==process.argv[3]) throw Error("Unexpected package: "+p.name+" "+p.version)' "$path/package.json" "$2" "$3"
  mv "$path" "$path.original"
  mkdir "$path"
  tar -xzf "/patches/$2.tgz" --strip-components=1 --no-same-owner -C "$path"
  node -e 'const p=require(process.argv[1]+"/package.json"); if(p.name!==process.argv[2] || p.version!==process.argv[3]) throw Error("Invalid patch"); require(process.argv[1])' "$path" "$2" "$4"
  rm -r "$path.original"
}

replace_package /usr/local/lib/node_modules/npm/node_modules http-cache-semantics 4.2.0 4.3.0
case "$ACTUAL_BASE" in
  actualbudget/actual-server:26.10.0@sha256:24645e971da6bb1a1f953d6859e307a0b29be1e8b4130a35b3220c209b5b860c)
    replace_package /app/node_modules http-cache-semantics 4.2.0 4.3.0
    replace_package /app/node_modules axios 1.18.1 1.21.0 ;;
  actualbudget/actual-server:26.11.0@sha256:06cf186569cf58d93e12659ff1a517b65b5b0ebee7050a3991d4bd8a1d398da6)
    replace_package /app/node_modules axios 1.20.0 1.21.0 ;;
  actualbudget/actual-server:26.12.0@sha256:8d54b6672b0f006b24280899baa16feb84f68b4e79b14040aaaed4227ebe3316) ;;
  *) echo 'Unreviewed Actual base image' >&2; exit 1 ;;
esac
