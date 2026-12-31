"""SoulChat: inpaint and outpaint. The picture comes over the network, no input files are written.
Copy this file into ComfyUI/custom_nodes and restart ComfyUI."""
import base64
import io
import json

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFilter, ImageOps

LIMIT = 4096


def blur(array, radius):
    """Gaussian blur of a float 0..1 array (H, W) or (H, W, 3)."""
    img = Image.fromarray(np.clip(array * 255 + 0.5, 0, 255).astype(np.uint8))
    return np.asarray(img.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255


class SoulChatPrepareEdit:
    """Picture -> canvas (sides divisible by 8) and mask of what has to be drawn."""

    @classmethod
    def INPUT_TYPES(cls):
        side = ("INT", {"default": 0, "min": 0, "max": 2048})
        return {"required": {"data": ("STRING", {"multiline": True}), "left": side, "right": side,
                             "top": side, "bottom": side, "areas": ("STRING", {"default": "[]"}),
                             "percent": ("BOOLEAN", {"default": False}),
                             "feather": ("INT", {"default": 24, "min": 0, "max": 256})}}

    RETURN_TYPES = ("IMAGE", "MASK", "INT", "INT")
    RETURN_NAMES = ("image", "mask", "width", "height")
    FUNCTION = "run"
    CATEGORY = "SoulChat"

    def run(self, data, left, right, top, bottom, areas, percent, feather):
        source = ImageOps.exif_transpose(Image.open(io.BytesIO(base64.b64decode(data)))).convert("RGB")
        w, h = source.size
        width, height = w + left + right, h + top + bottom
        if max(width, height) > LIMIT:
            raise ValueError(f"the result would be {width}x{height}, at most {LIMIT} pixels a side")
        full_w, full_h = (width + 7) // 8 * 8, (height + 7) // 8 * 8
        pixels = np.asarray(source, dtype=np.float32) / 255
        canvas = np.pad(pixels, ((top, full_h - top - h), (left, full_w - left - w), (0, 0)), mode="edge")
        mask = np.zeros((full_h, full_w), dtype=np.float32)

        if left or right or top or bottom:
            new = np.ones_like(mask, dtype=bool)
            new[top:top + h, left:left + w] = False
            new[height:, :] = False  # only padding to 8, cut off at the end
            new[:, width:] = False
            # stretched edges, softened: gives the sampler the colours to continue
            canvas[new] = blur(canvas, 24)[new]
            mask[new] = 1
            # a soft strip inside the old picture, along the sides that grow
            f = min(feather, w // 4, h // 4)
            ramp = np.linspace(1, 0, f + 2, dtype=np.float32)[1:-1]
            for i, value in enumerate(ramp):
                if left:
                    mask[top:top + h, left + i] = np.maximum(mask[top:top + h, left + i], value)
                if right:
                    mask[top:top + h, left + w - 1 - i] = np.maximum(mask[top:top + h, left + w - 1 - i], value)
                if top:
                    mask[top + i, left:left + w] = np.maximum(mask[top + i, left:left + w], value)
                if bottom:
                    mask[top + h - 1 - i, left:left + w] = np.maximum(mask[top + h - 1 - i, left:left + w], value)

        rects = json.loads(areas or "[]")
        if rects:
            layer = Image.new("L", (full_w, full_h), 0)
            pen = ImageDraw.Draw(layer)
            for r in rects:
                sx, sy = (w / 100, h / 100) if percent else (1, 1)
                x0, y0 = max(0, round(r["x"] * sx)), max(0, round(r["y"] * sy))
                x1, y1 = min(w, round((r["x"] + r["width"]) * sx)), min(h, round((r["y"] + r["height"]) * sy))
                if x1 <= x0 or y1 <= y0:
                    raise ValueError(f"the area {r} is outside the {w}x{h} picture")
                pen.rectangle([left + x0, top + y0, left + x1 - 1, top + y1 - 1], fill=255)
            hard = np.asarray(layer, dtype=np.float32) / 255
            soft = blur(hard, feather / 2) if feather else hard
            mask = np.maximum(mask, np.maximum(hard, soft))  # inside stays full, the edge fades outwards

        if not mask.any():
            raise ValueError("nothing to draw: give sides to extend or areas")
        return (torch.from_numpy(np.ascontiguousarray(canvas)).unsqueeze(0),
                torch.from_numpy(np.ascontiguousarray(mask)).unsqueeze(0), width, height)


class SoulChatFinishEdit:
    """Keeps the original pixels outside the mask and cuts off the padding."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"original": ("IMAGE",), "generated": ("IMAGE",), "mask": ("MASK",),
                             "width": ("INT", {"forceInput": True}), "height": ("INT", {"forceInput": True})}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "SoulChat"

    def run(self, original, generated, mask, width, height):
        m = mask[..., None]
        out = original * (1 - m) + generated[..., :3] * m
        return (out[:, :height, :width, :],)


NODE_CLASS_MAPPINGS = {"SoulChatPrepareEdit": SoulChatPrepareEdit, "SoulChatFinishEdit": SoulChatFinishEdit}
