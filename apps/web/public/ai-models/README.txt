AI models for the photo editor's "AI tools" mode (app/photo-editor/ai-tools.tsx).
They run in the visitor's browser; nothing is sent anywhere.

isnet/isnet-general-use-fp16w.onnx.part0 + .part1  (background removal)
  Model: IS-Net "general use" (DIS, Qin et al.), Apache-2.0 - https://github.com/xuebinqin/DIS
  File: isnet-general-use.onnx from rembg's model release
        https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx
        md5 fc16ebd8b0c10d971d3513d564d01e29 (matches the checksum rembg 2.0.92 pins)
  Our change: weights stored as float16 with Cast nodes back to float32 (same maths, half the
  size; max output difference 0.0004 on a test image), then split into two parts because GitHub
  warns above 50 MB. Joined file sha256 1446483fc4c1003da82fc712f26886b3ab9bd32d1c4f78c84c4f74fd9428d5ea.

migan/migan-512.onnx  (erase objects)
  Model: MI-GAN (Sargsyan et al., Picsart AI Research), MIT - https://github.com/Picsart-AI-Research/MI-GAN
  File: migan_traced.pt from IOPaint's model release
        https://github.com/Sanster/models/releases/download/migan/migan_traced.pt
        md5 76eb3b1a71c400ee3290524f7a11b89c (matches the checksum IOPaint 1.6.0 pins)
  Our change: exported from TorchScript to ONNX (opset 17), input [1,4,512,512], output [1,3,512,512];
  max difference from the original 0.000024.

esrgan-medium/x2, esrgan-medium/x4  (upscale)
  Models: UpscalerJS @upscalerjs/esrgan-medium 1.0.0 (npm), MIT, Copyright (c) 2022 Kevin Scott.
  Unchanged. Licence: esrgan-medium/LICENSE-upscalerjs.txt

Engines (public/ai):
  ai/ort  - onnxruntime-web 1.31.1 (npm), MIT, Copyright (c) Microsoft Corporation. Unchanged dist files.
  ai/tf   - @tensorflow/tfjs 4.22.0 (npm), Apache-2.0, Copyright Google LLC. Unchanged dist file.
