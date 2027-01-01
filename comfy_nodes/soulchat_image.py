"""SoulChat: inpaint, outpaint and loading a picture for upscale / refine. The picture comes over the network, no input files are written.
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


def resize(array, size, method=Image.LANCZOS):
    """Float array (H, W) or (H, W, 3) -> size (width, height)."""
    if array.ndim == 3:
        return np.stack([resize(array[..., c], size, method) for c in range(3)], axis=-1)
    img = Image.fromarray(np.ascontiguousarray(array, dtype=np.float32))  # 32 bit float, no rounding
    return np.clip(np.asarray(img.resize(size, method), dtype=np.float32), 0, 1)


def spread(pixels, hole):
    """Fills the hole with the colours around it (coarse to fine), for the "border" fill."""
    known = (~hole).astype(np.float32)
    h, w = hole.shape
    out, done = pixels * known[..., None], known > 0
    for step in (2, 4, 8, 16, 32, 64, 128, 256, 512, 1024):
        if done.all():
            break
        small = (max(1, w // step), max(1, h // step))
        weight = resize(known, small, Image.BOX)
        colour = resize(pixels * known[..., None], small, Image.BOX)
        colour = np.where(weight[..., None] > 1e-4, colour / np.maximum(weight, 1e-4)[..., None], 0)
        weight_up = resize((weight > 1e-4).astype(np.float32), (w, h), Image.BILINEAR)
        colour_up = resize(colour.astype(np.float32), (w, h), Image.BILINEAR)
        new = ~done & (weight_up > 0.5)
        out[new] = np.clip(colour_up[new] / weight_up[new][:, None], 0, 1)
        done |= new
    out[~done] = pixels[known > 0].mean(axis=0) if known.any() else 0.5
    return out


def load(data):
    source = ImageOps.exif_transpose(Image.open(io.BytesIO(base64.b64decode(data)))).convert("RGB")
    return np.asarray(source, dtype=np.float32) / 255


def tensor(array):
    return torch.from_numpy(np.array(array, dtype=np.float32)).unsqueeze(0)


class SoulChatLoadImage:
    """A picture that comes over the network."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"data": ("STRING", {"multiline": True})}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "SoulChat"

    def run(self, data):
        return (tensor(load(data)),)


class SoulChatPrepareEdit:
    """Picture -> the part the model works on (sides divisible by 8), its mask, and how to put it back."""

    @classmethod
    def INPUT_TYPES(cls):
        side = ("INT", {"default": 0, "min": 0, "max": 2048})
        return {"required": {"data": ("STRING", {"multiline": True}), "left": side, "right": side,
                             "top": side, "bottom": side, "areas": ("STRING", {"default": "[]"}),
                             "percent": ("BOOLEAN", {"default": False}),
                             "feather": ("INT", {"default": 24, "min": 0, "max": 256}),
                             "fill": (["stretch", "none", "neutral", "blur", "border"],),
                             "grow": ("INT", {"default": 0, "min": 0, "max": 256}),
                             "context": (["entire", "auto", "selection", "custom"],),
                             "context_area": ("STRING", {"default": "{}"}),
                             "size": ("INT", {"default": 1024, "min": 0, "max": 2048})}}

    RETURN_TYPES = ("IMAGE", "MASK", "SOULCHAT_CROP")
    RETURN_NAMES = ("image", "mask", "crop")
    FUNCTION = "run"
    CATEGORY = "SoulChat"

    def run(self, data, left, right, top, bottom, areas, percent, feather, fill, grow, context, context_area, size):
        pixels = load(data)
        h, w = pixels.shape[:2]
        width, height = w + left + right, h + top + bottom
        if max(width, height) > LIMIT:
            raise ValueError(f"the result would be {width}x{height}, at most {LIMIT} pixels a side")
        full_w, full_h = (width + 7) // 8 * 8, (height + 7) // 8 * 8
        canvas = np.pad(pixels, ((top, full_h - top - h), (left, full_w - left - w), (0, 0)), mode="edge")
        mask = np.zeros((full_h, full_w), dtype=np.float32)

        if left or right or top or bottom:
            new = np.ones_like(mask, dtype=bool)
            new[top:top + h, left:left + w] = False
            new[height:, :] = False  # only padding to 8, cut off at the end
            new[:, width:] = False
            if fill == "stretch":  # stretched edges, softened: colours to continue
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
                x0, y0 = max(0, round(r["x"] * sx) - grow), max(0, round(r["y"] * sy) - grow)
                x1 = min(w, round((r["x"] + r["width"]) * sx) + grow)
                y1 = min(h, round((r["y"] + r["height"]) * sy) + grow)
                if x1 <= x0 or y1 <= y0:
                    raise ValueError(f"the area {r} is outside the {w}x{h} picture")
                pen.rectangle([left + x0, top + y0, left + x1 - 1, top + y1 - 1], fill=255)
            hard = np.asarray(layer, dtype=np.float32) / 255
            soft = blur(hard, feather / 2) if feather else hard
            mask = np.maximum(mask, np.maximum(hard, soft))  # inside stays full, the edge fades outwards

        if not mask.any():
            raise ValueError("nothing to draw: give sides to extend or areas")
        # "fill": what the area holds before it is drawn (matters below denoise 1)
        if fill in ("neutral", "blur", "border"):
            if fill == "neutral":
                filled = np.full_like(canvas, 0.5)
            elif fill == "blur":
                filled = blur(canvas, 32)
            else:
                filled = spread(canvas, mask > 0.5)
            canvas = canvas * (1 - mask[..., None]) + filled * mask[..., None]

        # "context": the rectangle of the canvas the model sees
        box = (0, 0, full_w, full_h)
        if context != "entire":
            ys, xs = np.nonzero(mask > 0.01)
            x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
            if context == "custom":
                r = json.loads(context_area)
                sx, sy = (w / 100, h / 100) if percent else (1, 1)
                x0 = max(0, min(x0, left + round(r["x"] * sx)))
                y0 = max(0, min(y0, top + round(r["y"] * sy)))
                x1 = min(full_w, max(x1, left + round((r["x"] + r["width"]) * sx)))
                y1 = min(full_h, max(y1, top + round((r["y"] + r["height"]) * sy)))
            elif context == "auto":  # some surroundings, and not less than a quarter of the model's size
                pad = max(64, max(x1 - x0, y1 - y0) // 2)
                wide, high = max(x1 - x0 + 2 * pad, size // 2), max(y1 - y0 + 2 * pad, size // 2)
                cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
                wide, high = min(wide, full_w), min(high, full_h)
                x0 = max(0, min(cx - wide // 2, full_w - wide))
                y0 = max(0, min(cy - high // 2, full_h - high))
                x1, y1 = x0 + wide, y0 + high
            box = (x0, y0, x1, y1)

        x0, y0, x1, y1 = box
        part, part_mask = canvas[y0:y1, x0:x1], mask[y0:y1, x0:x1]
        # a part is drawn at the native size of the model: small areas get more detail
        scale = size / ((x1 - x0) * (y1 - y0)) ** 0.5 if size and context != "entire" else 1
        scale = min(scale, 2048 / max(x1 - x0, y1 - y0))
        tw = max(64, round((x1 - x0) * scale / 8) * 8)
        th = max(64, round((y1 - y0) * scale / 8) * 8)
        if (tw, th) != (x1 - x0, y1 - y0):
            part, part_mask = resize(part, (tw, th)), resize(part_mask, (tw, th), Image.BILINEAR)
        crop = {"canvas": canvas, "mask": mask, "box": box, "size": (width, height)}
        return (tensor(part), tensor(part_mask), crop)


class SoulChatFinishEdit:
    """Puts the drawn part back: pixels outside the mask stay, the padding is cut off."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"generated": ("IMAGE",), "crop": ("SOULCHAT_CROP",)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "SoulChat"

    def run(self, generated, crop):
        x0, y0, x1, y1 = crop["box"]
        width, height = crop["size"]
        part = np.asarray(generated[0, ..., :3].cpu(), dtype=np.float32)
        if part.shape[:2] != (y1 - y0, x1 - x0):
            part = resize(part, (x1 - x0, y1 - y0))
        out = np.array(crop["canvas"], dtype=np.float32)
        m = crop["mask"][y0:y1, x0:x1, None]
        out[y0:y1, x0:x1] = out[y0:y1, x0:x1] * (1 - m) + part * m
        return (tensor(out[:height, :width]),)


NODE_CLASS_MAPPINGS = {"SoulChatLoadImage": SoulChatLoadImage, "SoulChatPrepareEdit": SoulChatPrepareEdit,
                       "SoulChatFinishEdit": SoulChatFinishEdit}
