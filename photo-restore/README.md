# RestoreMyPhoto — browser-first MVP

A static, browser-only photo scanning and enhancement tool published as a subpath of the existing GitHub Pages site.

## User workflow

1. Choose an existing image or take a phone photo of a printed photograph.
2. Detect the four print edges with a lightweight Hough-line detector in a Web Worker, or drag the four corner handles manually.
3. Apply a four-point perspective transform (homography) to produce a rectangular image. The default aspect ratio is estimated from the four selected edges; common print ratios are optional.
4. Adjust brightness, contrast and saturation locally.
5. Optionally run Real-ESRGAN general x4v3 locally through ONNX Runtime Web. The model is fixed at 384×384 input and is tiled with overlap for WebGPU compatibility.
6. Download the straightened or AI-upscaled image.

## Architecture

- Static HTML/CSS/JavaScript. No application server or database.
- Automatic boundary detection uses a small, dependency-free JavaScript Sobel + Hough-line pipeline in a dedicated Web Worker; it does not load OpenCV or block the page's main thread.
- Perspective rectification is implemented in local JavaScript using an inverse homography and bilinear sampling; no photo is uploaded.
- AI upscaling runs in a dedicated Web Worker using ONNX Runtime Web 1.31.1. It prefers runtime binaries and the model hosted as static files on this GitHub Pages site, falls back to jsDelivr/unpkg and Hugging Face if needed, and falls back from WebGPU to WASM.
- The 4.9 MB ONNX model is vendored under `models/` from a pinned Hugging Face commit, SHA-256 checked, then cached with the browser Cache API. Hugging Face remains a fallback mirror.
- WebGPU is attempted first. WASM is the fallback. Without cross-origin isolation, WASM is configured for one thread.
- The original phone photo is kept in memory only; no analytics or photo-upload endpoint is included.

## Current scope and known limits

- The MVP does **not** yet remove individual scratches, repair tears/missing regions, restore faces with a dedicated face model, or colorize black-and-white images. Those require separate models, quality testing and commercial-license review.
- Automatic edge detection may fail when the print blends into the background, is covered, or has strong glare. Manual corner adjustment is the fallback. Detection can be cancelled without freezing the page.
- The first version corrects perspective, not complex paper curvature or folds.
- AI upscaling is capped to a browser-friendly input size (1280 px on desktop WebGPU, 768 px on mobile WebGPU, and 640 px on the CPU fallback). The result is 4× the AI input size, not necessarily 4× the original camera resolution.
- Safari/iOS generally uses the WASM path for ONNX Runtime Web; performance varies by device.

## Third-party components and model provenance

- ONNX Runtime Web 1.31.1 — MIT, https://github.com/microsoft/onnxruntime
- Real-ESRGAN general x4v3 static 384 ONNX — BSD-3-Clause, based on Xintao Wang et al., https://github.com/xinntao/Real-ESRGAN
- Model source: https://huggingface.co/Saimon8420/realesr-general-x4v3-web
- Model commit: `a09f86b0a5f8e3c2f2c9a0e40a65564bfc9214c1`
- Model SHA-256: `85ff534471b543c25d65079838763531070e18951e441d43edeed45f82ce320a`

The model is hosted as a static file on this GitHub Pages site. Its upstream source is the pinned Hugging Face model above; Hugging Face is used only as a fallback mirror. User photos are not sent to Hugging Face or any other server.

## Local test

Serve this directory over HTTPS or localhost (WebGPU and browser workers require a secure context in supported browsers). For example:

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080/`. Test in current Chrome or Edge for WebGPU. Safari and unsupported devices should use the WASM fallback for AI upscaling.
