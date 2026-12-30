# LoRA notes: trigger words and prompts (the user fills in the list below)

Using a LoRA with comfy__generate_image:
1. comfy__list_models shows the LoRA files that exist. Read the notes below for the one you need.
2. A LoRA works only with a checkpoint of the same base (SD 1.5, SDXL, Illustrious, Pony...). Pick such a checkpoint.
3. Put its prompt at the start of "prompt", then what the user wants. Add its negative prompt if there is one.
4. If it has several prompts (outfits, looks) and the user did not say which, ask before drawing.
5. If the LoRA is not listed below or has no prompt, ask the user for its trigger words. Never invent them.

## Template (copy for every LoRA)
## file_name.safetensors
- what: character / style / clothes
- base: Illustrious
- strength: 0.8
- prompt, default: trigger_word, hair and eyes
- prompt, school uniform: trigger_word, school uniform
- prompt, armor: trigger_word, armor
- negative:
- notes:

# The LoRAs of this user
