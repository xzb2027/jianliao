#!/usr/bin/env python3
"""把 Windows release 产物打成绿色版 zip：简聊.exe + WebView2Loader.dll（若存在）。

默认从 D:\\jl_target\\x86_64-pc-windows-gnu\\release 取文件（与 build.ps1 一致），
也可用环境变量 JIANLIAO_RELEASE_DIR 指定 release 目录。
"""
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION = open(os.path.join(ROOT, "VERSION.txt"), "r", encoding="utf-8").read().strip().splitlines()[0].strip()
REL = os.environ.get("JIANLIAO_RELEASE_DIR", r"D:\jl_target\x86_64-pc-windows-gnu\release")
OUT_DIR = os.path.join(ROOT, "dist")
STAGE = os.path.join(ROOT, ".tmp", "portable-stage")

exe = os.path.join(REL, "jianlian.exe")
if not os.path.isfile(exe):
    raise SystemExit("release exe 不存在: " + exe)

if os.path.isdir(STAGE):
    shutil.rmtree(STAGE)
os.makedirs(STAGE)

shutil.copy2(exe, os.path.join(STAGE, "简聊.exe"))
for extra in ("WebView2Loader.dll", "WebView2Loader_x64.dll"):
    p = os.path.join(REL, extra)
    if os.path.isfile(p):
        shutil.copy2(p, os.path.join(STAGE, extra))

os.makedirs(OUT_DIR, exist_ok=True)
out = os.path.join(OUT_DIR, f"简聊_v{VERSION}_绿色版.zip")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for fn in sorted(os.listdir(STAGE)):
        z.write(os.path.join(STAGE, fn), fn)

print("PORTABLE_OK", out, round(os.path.getsize(out) / 1024 / 1024, 2), "MB")