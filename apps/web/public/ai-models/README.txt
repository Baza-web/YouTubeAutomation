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

iat/iat-exposure.onnx, iat/iat-lol.onnx  (fix lighting: "Too dark or too bright" and "Very dark photo")
  Model: Illumination-Adaptive-Transformer, IAT (Cui et al., BMVC 2022), Apache-2.0,
         Copyright 2022 The University of Tokyo - https://github.com/cuiziteng/Illumination-Adaptive-Transformer
  Files: IAT_enhance/best_Epoch_exposure.pth and IAT_enhance/best_Epoch_lol_v1.pth from that repository.
  Our change: exported to ONNX (opset 17) with outputs mul, add, gamma, color so the browser can
  apply the result to the full-size photo; same maths as the original (max difference 0.00002).
  Licence: iat/LICENSE-IAT.txt
  md5 d71a596db4a1c6f6ef23bc36ef084f6e (exposure), 187fa500d6aa23e9c8c53cd1e6ab1005 (lol)

colorize/colorize-siggraph17.onnx.part0 + .part1  (colorize)
  Model: "Real-Time User-Guided Image Colorization with Learned Deep Priors" (Zhang et al., SIGGRAPH 2017),
         BSD-2-Clause, Copyright (c) 2016 Richard Zhang, Phillip Isola, Alexei A. Efros
         https://github.com/richzhang/colorization
  File: siggraph17-df00044c.pth from the authors' download location
        https://colorizers.s3.us-east-2.amazonaws.com/siggraph17-df00044c.pth (sha256 starts df00044c, as named)
  Our change: exported to ONNX (opset 17), input L [1,1,256,256], output ab [1,2,256,256]; weights stored as
  float16 with Cast nodes (largest difference from the original 0.13 on the a/b colour scale, which runs about -100 to 100).
  Licence: colorize/LICENSE-colorization.txt
  Split into two parts because GitHub warns above 50 MB. Joined file md5 55b478d71860ef5565667558aa1366f4

realesrgan/realesr-general-x4v3.onnx  (upscale)
  Model: Real-ESRGAN realesr-general-x4v3 (Wang et al.), BSD-3-Clause, Copyright (c) 2021 Xintao Wang
         https://github.com/xinntao/Real-ESRGAN
  Files: realesr-general-x4v3.pth and realesr-general-wdn-x4v3.pth from release v0.2.5.0
  Our change: the two weight sets blended 50/50 (Real-ESRGAN's own "denoise strength 0.5"), exported to
  ONNX (opset 17) with dynamic size, weights stored as float16 with Cast nodes (max difference 0.004).
  Licence: realesrgan/LICENSE-Real-ESRGAN.txt
  md5 5b3f6f81d1018783448c750dfcaf0c89

Engines (public/ai):
  ai/ort  - onnxruntime-web 1.31.1 (npm), MIT, Copyright (c) Microsoft Corporation. Unchanged dist files.
