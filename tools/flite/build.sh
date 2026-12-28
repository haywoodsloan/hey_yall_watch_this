#!/bin/bash
# Builds the robot voice's program (web/vendor/flite/flite.wasm.gz.bin) from Flite's own source.
# Runs inside the Emscripten image; web/vendor/flite/README.md has the whole command.
#   build.sh <Flite's source> <this folder> <where the program goes>
set -euo pipefail
src=$1 here=$2 out=$3
work=$(mktemp -d)
cp -r "$src"/{src,lang,include} "$work"
cd "$work"

files=$(ls src/{regex,hrg,stats,synth,lexicon,speech,wavesynth,cg}/*.c \
	src/utils/cst_{alloc,error,string,wchar,tokenstream,val,features,endian,socket,val_const,val_user,args,url,mmap_none,file_stdio}.c \
	src/audio/{auclient,audio,au_streaming,au_none}.c \
	lang/usenglish/*.c lang/cmu_us_rms/*.c \
	lang/cmulex/cmu_{lts_rules,lts_model,lex,lex_entries,lex_data,postlex}.c)

emcc -O3 -flto -w -DCST_AUDIO_NONE -DCST_NO_SOCKETS \
	-Iinclude -Isrc/{regex,audio,cg,speech,synth} -Ilang/{usenglish,cmulex,cmu_us_rms} \
	$files "$here/say.c" -o flite.wasm --no-entry \
	-sSTANDALONE_WASM -sSUPPORT_LONGJMP=wasm -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=256MB \
	-sSTACK_SIZE=1MB
gzip -9n < flite.wasm > "$out/flite.wasm.gz.bin"
wc -c flite.wasm "$out/flite.wasm.gz.bin"
sha256sum flite.wasm "$out/flite.wasm.gz.bin"
