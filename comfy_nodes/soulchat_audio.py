"""SoulChat: audio goes in and out of ComfyUI over the network, no files are written.
Copy this file into ComfyUI/custom_nodes and restart ComfyUI."""
import base64
import io

import av
import numpy as np
import torch
from server import PromptServer

EVENT = 7001  # binary websocket event of the finished track


def decode(raw):
    resampler = av.AudioResampler(format="fltp", layout="stereo", rate=48000)
    with av.open(io.BytesIO(raw)) as src:
        parts = [r.to_ndarray() for f in src.decode(audio=0) for r in resampler.resample(f)]
    parts += [r.to_ndarray() for r in resampler.resample(None)]
    return np.concatenate(parts, axis=1), 48000


def encode(wave, rate, fmt):
    buf = io.BytesIO()
    layout = "mono" if wave.shape[0] == 1 else "stereo"
    with av.open(buf, "w", format=fmt) as out:
        mp3 = fmt == "mp3"
        stream = out.add_stream("libmp3lame" if mp3 else "flac", rate=rate if not mp3 or rate == 44100 else 48000, layout=layout)
        if mp3:
            stream.bit_rate = 256000
        frame = av.AudioFrame.from_ndarray(np.ascontiguousarray(wave[:2], dtype=np.float32), format="fltp", layout=layout)
        frame.sample_rate = rate
        resampler = av.AudioResampler(format=stream.codec_context.format or ("fltp" if mp3 else "s16"), layout=layout, rate=stream.rate)
        for r in resampler.resample(frame) + resampler.resample(None):
            out.mux(stream.encode(r))
        out.mux(stream.encode(None))
    return buf.getvalue()


class SoulChatLoadAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"data": ("STRING", {"default": "", "multiline": True})}}

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "load"
    CATEGORY = "soulchat"

    def load(self, data):
        wave, rate = decode(base64.b64decode(data))
        return ({"waveform": torch.from_numpy(wave).unsqueeze(0), "sample_rate": rate},)


class SoulChatSendAudio:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",), "format": (["mp3", "flac"],)}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "send"
    CATEGORY = "soulchat"

    def send(self, audio, format):
        server = PromptServer.instance
        data = encode(audio["waveform"][0].cpu().float().numpy(), audio["sample_rate"], format)
        server.send_sync(EVENT, data, server.client_id)
        return {}


NODE_CLASS_MAPPINGS = {"SoulChatLoadAudio": SoulChatLoadAudio, "SoulChatSendAudio": SoulChatSendAudio}
