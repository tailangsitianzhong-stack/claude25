#!/bin/sh
# Blender (bpy) を Python の仮想環境に入れる。使い方: sh tools/blender/setup.sh  → .blender-venv/bin/python で bpy が使える
set -e
python3 -m venv .blender-venv
.blender-venv/bin/pip install -q bpy
.blender-venv/bin/python -c "import bpy; print('bpy', bpy.app.version_string)"
