import {
  initializeImageMagick,
  ImageMagick,
  MagickFormat,
} from '@imagemagick/magick-wasm';


const ImageFormatDict = {
  "jpg": MagickFormat.Jpeg,
  "jpeg": MagickFormat.Jpeg,
  "webp": MagickFormat.WebP,
  "avif": MagickFormat.Avif,
  "jxl": MagickFormat.Jxl
}

async function initMagick() {
  const wasm_data = await fetch("magick.wasm")
    .then(response => {
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      return response.arrayBuffer();
    });

  await initializeImageMagick(wasm_data);

}

const _init = initMagick();

// Web Worker 脚本
self.onmessage = async (e: MessageEvent) => {
  await _init
  const image_buffer = e.data.image_buffer;
  const image_format = e.data.image_param.format;
  const image_quality = e.data.image_param.quality;
  ImageMagick.read(new Uint8Array(image_buffer), async image => {
    // image.rotate(180);
    image.quality = image_quality;
    image.write(ImageFormatDict[image_format], async out_image => {
      self.postMessage({ image_out_buffer: out_image, status: "success" });
    });

  });
}

