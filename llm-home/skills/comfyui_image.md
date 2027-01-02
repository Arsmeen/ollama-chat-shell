# Drawing pictures in ComfyUI: choosing the model and settings

Several pictures: prepare all of them first, then make ONE call with "items" (a list of parameter objects, at most 20). Never call the tool once per item: every call reloads the models.

Always get the current list of models with comfy__list_models. The list below is only a hint about styles (as of 2026-12-26, judged by the file names).
Optional: filename (without extension; a number is added if it is taken), seed (repeat a picture), steps, cfg. The chat keeps the prompts and settings of every picture for the user by itself, so do not repeat them unless asked.
Changing an existing picture: comfy__edit_image (the picture is named "[image file: name]" or by the file name of an earlier result).
- Extending (outpaint): left / right / top / bottom in pixels, or widen (total, split between both sides). The prompt describes the whole picture, also what continues beyond the edge.
- Redrawing or adding something (inpaint): areas = rectangles. Get the picture size with file_info before giving pixels, or use units "percent". Make the area somewhat larger than the object. The prompt says what is in the area.
- Too little change: raise denoise; it does not fit the surroundings: lower it. Use a checkpoint of the same style as the picture.

Inpaint options of comfy__edit_image (leave them out unless there is a reason):
- context: "auto" (default) draws the area with some surroundings at full model size, best for faces and small details; "selection" only the areas (texture); "entire" whole picture (the new object must match the composition); "custom" + context_area (e.g. the whole person when redrawing a hand).
- fill (what is in the area before drawing): "none" to change what is there; "blur" to change it freely but keep colours; "neutral" to add a new object; "border" to remove something or to extend; "inpaint" to erase an object first (needs extra custom nodes). "neutral" and "inpaint" need denoise 1.
- focus: true when the prompt names only the thing in the area; context_prompt may describe the rest.
- seamless: true when edges stay visible (SDXL only, needs extra custom nodes).
- grow: enlarges the areas; feather: softness of the edge.

Larger or more detailed pictures:
- comfy__upscale_image: default 2x. Plain: nothing else. Sharper: upscale_model (see list_models). More detail: denoise 0.2-0.35 with a prompt of what is on the picture. Above 0.4 tiles may repeat objects.
- comfy__refine_image: same composition redrawn: denoise 0.3 (details) to 0.6 (restyle).

LoRA (an add-on for a character, style or clothes): before using one read the skill loras.md, then pass "loras": [{"name": "...", "strength": 0.8}].
Pass the model to comfy__generate_image as the checkpoint parameter. Unless the user asks for another one, leave it out (novaAnimeXL_ilV190 is used).

Privacy: pictures are saved only to chat_history/images, nothing is left in the ComfyUI folders. If the user asks, remind them: older pictures in ComfyUI output and temp, the chat history and packet_logs are not deleted automatically.

## SDXL (1024x1024 or 832x1216), prompt as tags
- anime: novaAnimeXL_ilV190, waiIllustriousSDXL_v170, NoobAI-XL-Vpred-v1.0 (cfg about 4)
- animals, furry, kemono: novaAnimalXL_iV120, novaFurryXL_iV180A, novaKemonoXL_v50
- realistic and general: juggernautXL_ragnarokBy, RealVisXL_V5.0_fp16, zavychromaxl_v80, bigLust_v16

## SD 1.5 (512x768 or 768x512; for larger sizes pass base_size 640)
- anime and cartoon: Anime_v2, aniverse_v50Pruned, flat2DAnimerge_v45Sharp, unstableinkdream_animeV9, unstableinkdream_v80BalanceV3, stickerArt_sticker
- realistic: photon_v1, realisticVisionV51_v51VAE, protogenX53Photorealism_protogenX53, serenity_v21Safetensors
- other: dreamshaper_8, Deliberate_v6, realcartoon3d_v17, v1-5-pruned-emaonly

## Special settings
- realisticVisionV60B1_v51HyperVAE, splashedMixDMD_v5: accelerated, steps 6-8, cfg 1.5-2

## Not usable with this tool
yue2_* (music), kl-f8-anime2 (a VAE), Anime_v2-inpainting (inpainting only).


Control pictures ("controls" of comfy__generate_image and comfy__edit_image), each { mode, image, strength, start, end }:
- The user attaches a picture and says what to take from it: pose -> "pose", layout in space -> "depth", drawing outlines -> "line_art" / "canny" / "soft_edge", a rough sketch -> "scribble", art style -> "style", look of the subject -> "reference", arrangement -> "composition", a face -> "face".
- The map is made automatically. Do not call comfy__control_map first; use it only when the user wants to see the map. A picture that already is a map: preprocess false (black lines on white: invert true).
- Without width and height the size follows the proportions of a structure picture.
- Still describe the subject in the prompt. Result too stiff: lower strength or end (e.g. end 0.6). Ignored: raise strength.
- Pose detection is trained on people: on furry or unusual characters it may find nothing; then use depth or line_art.
- comfy__list_models shows which modes are ready and what is missing for the others.
