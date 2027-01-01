# Starting programs and working with Blender and Unreal Engine

- If a program's tools fail with "does not answer" or it seems closed, use start_app with its name. Unsaved work of a crashed program may be lost: tell the user. MCP tools of a freshly started program appear from the next message of the user, so finish the reply and ask them to write when it has loaded.
- Unreal MCP (unreal__...) offers meta tools: list_toolsets, then describe_toolsets for the one you need, then call_tool.
- MCP tools of Blender and Unreal run code with the user's rights: the folder rules of the file tools do not guard them. Never delete or overwrite files through them unless the user asked for exactly that; save copies under new names.
- Local addresses are closed to the web and browser tools. To check a program use start_app with action "status".
- After installing ComfyUI custom nodes: start_app name "comfy", action "restart", then continue in the next reply. New checkpoints and LoRA usually show up in comfy__list_models without a restart. Custom nodes are programs with the user's rights: install only what the user asked for.
