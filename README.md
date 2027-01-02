# Ollama Chat Shell

This is a simple chat shell UI for convenient communication with Ollama models, made as a pet project with heavy AI assistance.  
**Requires a running Ollama instance on your machine!**

Binary standalone archives of this chat can be found here - [simpra.org/soulchat](https://www.simpra.org/soulchat/?lang=en)

The project was originally created for the *gemma3:12b* model, but you can use any model supported by Ollama and your hardware.

It stores chat history into the chat_history/ChatHistory.json.gz, and monitors the history file size according to the config option history_max_file_kb, creating additional archive files if necessary.

Since gemma3:12b only sees images during initialization, and cannot do so in the chat, I implemented it so that if an image is attached to a message, such a message reinitializes the model so that it can see it. But it does not see the history of messages before this request, it is important to remember this. For testing, I added the image_include_messages option - it forcibly includes the specified number of chat threads in the message, but all attempts except 0 more often caused hallucinations in the model. The next message after this one with an image will already include the entire history up to the history_max_chars limit normally.

Remember, on first run, if no model downloaded with ollama, this chat will wait until model downloads, so this time is depends of model and your internet speed.

If the model did not respond for a long time and the error "⚠️ TypeError: fetch failed" appeared in the chat - the model is too "heavy" for your hardware, look for a smaller version or another one.

## Quick Features

- Clean chat interface for text conversations with Ollama models  
- Configurable in *config.json* (see below)  
- Minimal dependencies

## How to use

### 1. Install Node.js

- Download and install Node.js (version 18+ recommended):  
  https://nodejs.org/en/download/

### 2. Install dependencies

*npm install*

### 3. Change your *config.json*

In this repo the config does NOT contain API keys, but if you fork or extend the project with your own keys or tokens, be careful not to commit them to public repos!

### 4. Run in development mode

*npm start*

### 5. Build an exe (Windows)

*npm run make*

After build is complete, look for the .exe installer and/or the standalone archive in the *dist/* or *build/* folder.

---

## Context limit and reserve

The history that is sent to the model with every request is limited by `history_max_chars` (in characters). Messages are cut off **whole** (a pair "your message + the reply"), starting with the oldest one.

`history_max_hold` (default `0` = off) makes the beginning of the context stay the same for many requests in a row. Ollama does not have to process again the part of the prompt that is identical to the previous request, so replies start much sooner when the history is long. When the context grows over `history_max_chars`, the oldest messages are cut off until only `history_max_chars - history_max_hold` characters are left; the new messages are then added at the end and nothing is cut until the limit is reached again. A good value is about a quarter to a third of `history_max_chars`. The console shows after every request whether the beginning of the context was "unchanged" or "moved".

## Search and code navigation

- **Ctrl+F** opens the search bar above the chat. It searches all messages (also inside collapsed thoughts and code), highlights every match and scrolls to the current one. Enter / F3 = next, Shift+Enter / Shift+F3 = previous, Esc = close. Selected text is used as the query.
- Every code frame has **▲ ▼** arrows on the left of its header that scroll to the previous / next code frame of the same message. An arrow that leads nowhere is hidden.

## Attachments

Which files can be attached (with the Files button or by dragging them onto the input bar) is set in config.json -> `allowed_file_extensions` (a list like `[".js", ".py", ".csv"]`; images are always allowed). Add an extension there and it works for both the file dialog and drag & drop.

## Remote Ollama server

By default the app talks to a local Ollama (`127.0.0.1:11434`). To use a server on another machine set in config.json:

```json
"ollama_host": "192.168.1.50",
"ollama_port": 11434
```

`ollama_host` also accepts `host:port`, or a full URL such as `https://ollama.example.com` (for a server behind a reverse proxy; the port is then taken from the URL unless `ollama_port` is set). If both options are missing or invalid, `127.0.0.1:11434` is used. The app uses only the HTTP API (also to check for and download the model), so the `ollama` command line tool is not needed on the machine where the chat runs. On the server side Ollama must listen on the network (`OLLAMA_HOST=0.0.0.0`) and the port must be open in the firewall.

`ollama_timeout_sec` (default `0` = no limit) is the longest time to wait for the first token and between tokens. It matters for very long prompts: Ollama may need several minutes to process them, and without this setting Node's built-in 5 minute limit would abort the request. A running request can always be stopped with the Cancel button.

While a reply is awaited, the app pings Ollama (`/api/version`) every `ollama_ping_sec` seconds (default `10`, `0` = off). If `ollama_ping_fails` pings in a row (default `3`) get no answer, the server is frozen or unreachable and the request is stopped with the message "Ollama process halted or closed" instead of waiting forever. A server that is merely busy with a long prompt still answers pings, so slow replies are not affected. (A killed Ollama process is noticed at once without any ping: the operating system closes the connection.)

## Thoughts: levels and packet log

`thought_levels` sets what the **ThoughtLv 0 / 1 / 2** list sends to Ollama (the `think` parameter). `null` = send nothing, the model uses its default. Which values work depends on the model; if the model rejects the parameter, the request is repeated without it.

Ollama sends thoughts in a field of their own (`reasoning` / `thinking`). The field names and the marks put around the thoughts are set in *parser-rules.json* -> `stream`.

`"log_packets": true` writes every packet received from the server to `log_dir`, one `.jsonl` file (one JSON object per line) per request; only the newest `log_max_files` files are kept. The prompt and images are not written, but the replies of the model are, so treat the folder as private.

## Model memory (keep_alive)

`keep_alive` is how long Ollama keeps the model loaded after a request: `"30m"`, `"2h"`, a number of seconds, `-1` = until Ollama stops, `0` = unload at once. `null` or no option = the server's own setting (`OLLAMA_KEEP_ALIVE`, 5 minutes by default). Another program using the same model can change this time with its own requests.

The **Load** / **Unload** buttons under **−** / **+** put the chat model into memory or free it without stopping Ollama. They are off while a reply is being written; a message sent to an unloaded model loads it by itself.

## File information

The tool `file_info` gives size, creation and modification time, the duration of audio (mp3, wav, flac, ogg, opus, m4a) and the size of pictures. It follows the same folder access rules as reading; tracks of the chat can be named without a path.

## Message queue and deleting

Send while a reply is being written and the message waits in a queue. Bubbles above the input: orange = being answered, grey = waiting (✕ removes it), green = what you are typing; a click opens one. A waiting message can be edited; leaving it keeps the edits. After Cancel or an error the queue pauses until you press Send or ▶. Tick the box with the bell next to Send to hear the bell when that very message is answered, not only at the end of the queue (a red dot marks its bubble; like the other bell it rings only when the window is not in focus). The queue is not kept when the window is reloaded.

The bin icon left of your message deletes it with the reply from the history and the context, optionally with the pictures and tracks the reply made (recycle bin). Older copies in archived history files and in packet_logs stay.

**Clear** only hides the feed; **Unclear** under it brings the messages back (until the window is reloaded). Drag the top edge of the input area to change its height (double click: the usual one).

## LoRA

Put LoRA files into `ComfyUI/models/loras` and describe their trigger words in `llm-home/skills/loras.md` (keep a copy: an update of the project brings an empty template). `generate_image` takes `loras: [{name, strength}]`.

## Downloading and linking

`download_file` saves a file from the web into the home folder or a granted folder, only through `"proxy"`; nothing is overwritten, an unfinished file is removed, `"max_download_gb"` limits the size. `make_links` makes symbolic (or hard) links in one folder to the model files of another, instead of copies. It works for single files too. On Windows symbolic links need administrator rights: the tool asks with the usual UAC window (not needed in Developer Mode); hard links need one drive. Deleting or moving a link with `manage_files` works on the link, not on the original.

## Extending and inpainting pictures

Copy `comfy_nodes/soulchat_image.py` into `ComfyUI/custom_nodes` and restart ComfyUI. `edit_image` then extends a picture to any side or redraws rectangles of it; other pixels stay as they were. An attached picture that is not in `chat_history/images` yet is copied to `chat_history/imagesattached`; the copy goes to the recycle bin when you take the attachment back or delete its message and nothing else uses it (leftovers are removed at start); in a sent message each one is an icon (hover: name, click: copy the name).

## Browser

`browser_open`, `browser_read`, `browser_action`, `browser_screenshot`, `browser_close` (tools.json `"enabled"`) drive the Chrome or Edge installed on the computer (puppeteer + stealth plugin, nothing is downloaded), only through `"proxy"`, in a temporary profile. It starts with the first use and stays open, with its page, until the queue of messages is answered; Cancel and quitting the chat close it. Settings in tools.json -> `"browser"`: `path` (empty = find Chrome, then Edge), `headless` (`false` shows the window), `lang`, `close_after_sec` (keep it open this long after the last reply), `timeout_sec`. Screenshots go to `chat_history/screens/<date>/Browser_<site>_<time>.jpg`. Opening, clicking and typing are confirmed like web requests (`confirm_web`). Files a page offers are saved into `<home_dir>/downloads` (nothing is overwritten, `max_download_gb` applies, `"downloads": false` refuses them); unfinished ones are kept in `downloads/.partial` until done, and the browser waits for them before closing. Stealth makes captchas rarer, it does not remove them; Tor exits get them often.

Only when asked, the model shows the browser (`browser_open` `visible`, or `browser_action` `window`: show, maximize, fullscreen, minimize, normal, hide). A visible window stays open after the replies.

## New Tor address

`tor_new_ip` sends `NEWNYM` to Tor's control port (tools.json `"tor": { "control_port": 9051, "password": "" }`; 9151 for Tor Browser) and closes the browser. Start Tor with `--ControlPort 9051 --CookieAuthentication 1` (`apps.tor.args`, see config.json). Without a control port, a tor started by the chat is restarted instead.

## Unloading the model for tools

`vram_delay_ms` (config.json, default 1000): a tool that ends or fails sooner does not cost an unload. `vram_probe` (default true): first a trial run, then the unload, then the real run; the ComfyUI tools check everything in the trial without starting a task, other tools are run for the delay and cancelled. With `false` the model is unloaded while the tool is already running.

## Control pictures (Krita AI Diffusion modes)

`generate_image` and `edit_image` take `controls`: `reference`, `style`, `composition`, `face` (IP-Adapter) and `scribble`, `line_art`, `soft_edge`, `canny`, `depth`, `normal`, `pose`, `segment`, `unblur`, `stencil`, `hands` (ControlNet). Maps are made from the attached picture automatically; `control_map` only shows one. `list_models` tells what is ready. SDXL / Illustrious checkpoints only.

Needed in ComfyUI: `comfy_nodes/soulchat_image.py` (as for editing); custom nodes [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) (preprocessors) and [ComfyUI_IPAdapter_plus](https://github.com/cubiq/ComfyUI_IPAdapter_plus); model files, found by name:

- `models/controlnet`: xinsir `controlnet-union-sdxl` promax covers most modes; NoobAI ControlNets are preferred for their mode if present; `stencil` needs a QR code ControlNet.
- `models/ipadapter`: NOOB-IPA or `ip-adapter-plus_sdxl_vit-h`; for `face` `ip-adapter-plus-face_sdxl_vit-h`.
- `models/clip_vision`: CLIP ViT-H, or ViT-bigG for NOOB-IPA.

The preprocessors download their own detection models from Hugging Face on first use, directly and not through `proxy`. Models already downloaded by Krita can be shared with ComfyUI through `extra_model_paths.yaml`.

## Programs: status and restart

`start_app` also takes `action`: `status` (with the answer of the app's `url`) and `restart` (only a program the chat has started).

## Upscale, refine, inpaint options

`upscale_image` (plain resizing and / or an AI upscaler from `ComfyUI/models/upscale_models`, optional diffusion redraw in tiles) and `refine_image` (img2img). `edit_image` has `context`, `fill`, `focus`, `grow`, `sampler`, `scheduler` and `seamless`. **Copy the new `comfy_nodes/soulchat_image.py` into `ComfyUI/custom_nodes` again.** `seamless` and `fill: "inpaint"` also need the custom nodes [comfyui-inpaint-nodes](https://github.com/Acly/comfyui-inpaint-nodes) with model files in `ComfyUI/models/inpaint`: `fooocus_inpaint_head.pth` and `inpaint_v26.fooocus.patch` (seamless, SDXL only), `big-lama.pt` or a MAT model (fill).

## Trying the tools by hand

The menu **Tools** lists what the model can call now. A click opens a window with the tool's parameters; **Run** calls it exactly as the model would (confirmations, folder rules, auto-start of programs, size limit of the answer) and shows the answer, pictures and audio. **Cancel** stops it. Nothing of it goes into the history or the context.

## Protected folders

`"blocked_folders"` in tools.json lists folders the file tools and the Docker sandbox never open, even with access given earlier. An entry means the folder and the files right in it; its subfolders work as usual (access is asked). `Windows` = a folder of this name anywhere, `*:\\` = any drive root, `%APPDATA%` = that folder, `*` = one folder name, a trailing `\\**` = everything below too. home_dir is never blocked. **Not covered:** `run_command` with `command_sandbox: "free"` and MCP servers of other programs.

## Programs and screenshots

`"apps"` in config.json: `path` (in JSON write `\\` or `/`), optional `args`, `process` (name of the running process if it differs from the file), `screenshot: true` (its windows may be captured), `autostart: true` (start with the chat). The model can only choose a name from this list (`start_app`). `screenshot` captures any monitor or a window of an allowed program into `chat_history/screens/<date>/`; the model needs vision. Both are switched on in tools.json `"enabled"`; `"screenshot_sound"` rings when a screenshot is taken while the window is not in focus. Pictures that MCP servers return are shown to the model too.

**Started when needed:** `needed_by: ["web"]` (the web tools) or `["comfy"]` (an MCP server's name) together with `port` or `url` (how to tell that it is ready) starts the program before such a tool runs, without a question. `wait_for` = a line of its output to wait for, `wait_sec` = how long at most (240), `cwd` = its folder. `hidden: true` starts it without a window; such a program ends together with the chat. Cancel while it is starting stops it.

**Ollama:** the `ollama` entry (`needed_by: ["ollama"]`) runs `ollama serve` without a window when the chat starts and nothing answers, so the Ollama app and its window are not needed; it ends together with the chat. Settings made in the Ollama app are not used then. `"env": {"OLLAMA_MODELS": "..."}` in the entry is **optional**: it is needed only if your models are not in the standard folder (`%USERPROFILE%\.ollama\models`) and the `OLLAMA_MODELS` environment variable is not set in Windows. The example value `C:/path/to/...` is ignored. `path` may use `%VARIABLES%`.

### Filling in the "comfy" entry

Comfy Desktop has no headless mode, so the `comfy` entry runs the ComfyUI server itself, with the Python of your installation. The easiest way to get the right values is to copy them from a running ComfyUI.

1. Start ComfyUI the usual way (e.g. Comfy Desktop) and wait until it has loaded.
2. Run in PowerShell:

```powershell
Get-CimInstance Win32_Process -Filter "name='python.exe'" | Where-Object CommandLine -match 'main.py' | ForEach-Object CommandLine
```

The same line may appear twice (the Python of a `.venv` starts a child process): one is enough. It looks like this:

```
D:\Comfy\Installs\ComfyUI\.venv\Scripts\python.exe -s ComfyUI\main.py --enable-manager --extra-model-paths-config "C:\Users\<you>\AppData\Roaming\Comfy Desktop\instance-model-paths\inst-<id>.yaml" --input-directory D:\Comfy\Shared\input --output-directory D:\Comfy\Shared\output
```

3. Put it into config.json -> `apps`:

```json
"comfy": {
  "path": "D:/Comfy/Installs/ComfyUI/.venv/Scripts/python.exe",
  "cwd": "D:/Comfy/Installs/ComfyUI",
  "args": [
    "-s", "ComfyUI/main.py",
    "--port", "8188",
    "--disable-auto-launch",
    "--enable-manager",
    "--extra-model-paths-config", "C:/Users/<you>/AppData/Roaming/Comfy Desktop/instance-model-paths/inst-<id>.yaml",
    "--input-directory", "D:/Comfy/Shared/input",
    "--output-directory", "D:/Comfy/Shared/output"
  ],
  "hidden": true,
  "needed_by": ["comfy"],
  "url": "http://127.0.0.1:8188/system_stats"
}
```

- The first part of the line is `path`, the rest goes into `args`, one element each. Use `/` or `\\` in paths; a path with spaces stays one element, without extra quotes.
- `cwd` is needed when `main.py` is given with a relative path: it is the folder that path starts from.
- Keep the arguments with your models, input and output folders, otherwise the hidden ComfyUI may not see your checkpoints. `--feature-flag ...`, `--enable-assets` and `--enable-agent` belong to the desktop interface and can be left out.
- Use the same port in `args` and `url`. Port 8000 would collide with Unreal's MCP server.
- The name of the yaml file belongs to that installation: update it if you install anew.

4. Close Comfy Desktop completely (the tray icon too), restart the chat and run `start_app` with `name: comfy` from the **Tools** menu. The first start may take a couple of minutes. While another ComfyUI holds the port, the chat uses that one and cannot restart it.

## Blender and Unreal Engine (MCP)

Both are in tools.json with `"enabled": false`: set `true` for the one you use. **Their tools run any code in the program with your rights** (they can delete files past the recycle bin and ignore protected folders), so keep confirmations on. Cancel tells the server, but code already running inside the program may finish.

**Blender** (official Blender Lab MCP, Blender 5.1+):
1. Install [uv](https://docs.astral.sh/uv/) and Git, restart the chat.
2. In Blender: Preferences -> System: allow online access; Get Extensions -> Repositories -> add `https://lab.blender.org/`, install **MCP**, check that its server is running (localhost:9876). See [the page](https://www.blender.org/lab/mcp-server/).
3. Once, in a console (the first download is longer than the chat waits): `uvx --python 3.11 --from "git+https://projects.blender.org/lab/blender_mcp.git@2cea8d566dde07fbac28a61d698909d69724e853#subdirectory=mcp" blender-mcp --help`

**Unreal Engine 5.8 / 5.9** ([Unreal MCP](https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor), experimental):
1. Edit -> Plugins: enable **Unreal MCP** and **All Toolsets**, restart the editor.
2. Editor Preferences -> Agentic Workflows -> Model Context Protocol: **Auto Start Server** on (`http://127.0.0.1:8000/mcp`).
3. Open a project: without one the server is not there. To start it with a project, put the .uproject path into `args`.

The chat reconnects to an HTTP server with the next message. HTTP MCP servers must be on this computer (`127.0.0.1` / `localhost`).

## System prompt from files

`system_prompt` is a string or a list: `["Your role is an assistant", "file:personality.md", "formatting.txt"]`. Files are plain text, looked up next to config.json (or by full path), joined in the list order. The chat shows which files were read.

## Side panel and colors

The panel is hidden: a short click on the small arrow scrolls to the start of the message, holding it opens the panel. **View -> Always show side panel** pins it. **Find** opens the search. **Colors -> Customize colors…** opens a live editor of the *Custom* theme (saved automatically, can be reset to any preset). **Colors** also switches themes; the palettes are kept in `theme.json` and can be edited (then **Colors -> Apply colors file**).

## Tools

`tools.json` (next to config.json) lists the tools the model may call: `get_time`, `web_search`, `web_fetch`. Web tools work only through `proxy` (`socks5://` or `http://`; Tor: port 9050, Tor Browser: 9150). `search_url` is DuckDuckGo HTML or a SearXNG address with `format=json`. Tools work in text chat, not in requests with images. `num_ctx` in config.json enlarges the context.

## Files and skills

`list_dir`, `read_file` and `write_file` work only inside `home_dir` (relative to tools.json). Writing needs `allow_write` and your confirmation every time; every previous version is kept as `.bak1`, `.bak2`, … (the highest number is the newest). With file access on, web requests are confirmed too (`confirm_web`). Skills are `.md` files in `home_dir/skills`; the model gets their names and first lines. Do not point `home_dir` at the folder with the app's own settings.

## MCP servers and auto approval

`mcp_servers` in tools.json: `"name": { "command": "npx", "args": [...], "env": {...} }` (stdio servers only). `"command": "node"` runs on the Node.js built into Electron (version 20), so nothing has to be installed; `npx` servers still need Node.js, and a full path to node.exe picks another version. `"tools": ["a","b"]` offers only those tools of the server. Each call is confirmed; `"auto_approve": true` inside a server trusts that server. **An MCP server is an ordinary program with your rights: `home_dir` and `proxy` do not restrict it.** `"auto_approve": true` at the top level turns off all confirmations (for advanced users, off by default).

Pictures appear in the chat as thumbnails (click to enlarge); **View -> Blur pictures** (Ctrl+B) hides them until clicked.

`mcp-servers/comfy-image.js` draws with a running ComfyUI (port 8188 or 8000). Settings in the server's `env`: `COMFY_URL`, `COMFY_HIRES_DENOISE` (0.4: how much the second pass of large pictures redraws), `COMFY_CHECKPOINT`, `COMFY_STEPS`, `COMFY_CFG`, `COMFY_FORMAT` (`jpg` by default, `png`, `webp`), `COMFY_JPG_QUALITY`. JPG files do not keep the ComfyUI workflow inside, PNG does.

**Private mode** (default): pictures are sent by ComfyUI over the network (`SaveImageWebsocket`), saved only to `chat_history/images`, and the task is deleted from ComfyUI's history. No WEBP in this mode. `COMFY_PRIVATE=0` returns to ordinary ComfyUI files. ComfyUI's own console log, the chat history and `packet_logs` are not affected.

## Cancel

Cancel stops the whole chain: the model, the running tool and the work the tool started elsewhere (a ComfyUI task). Rule for new tools and MCP servers: take the abort signal (MCP: `notifications/cancelled`, closed stdin) and stop the external work too.

## Other folders, pictures, commands

Naming a folder outside `home_dir` asks for access to it (with `auto_approve` it is given without asking). Access is recorded in `chat_history/folder-access.log` and lasts as long as its line is there: delete the line (or the file) to take it back. The app's own folder stays closed, except subfolders of `chat_history`, which can be granted like any other folder. After a refusal no other folder is asked for in the same reply. `manage_files` moves, copies, renames, makes folders and deletes to the recycle bin; `view_image` shows pictures to a vision model. `run_command` needs `"allow_commands": true`: **a command is not limited to the opened folders.** With `auto_approve` as well, any text the model reads can lead to a command on your computer.

## Command sandbox (Docker)

`"allow_commands": true` (the default) turns on `run_command`. `command_sandbox` in tools.json:

- `"docker"` (default): every command runs in a new Linux container (Debian, `sh`) without network; only `home_dir` and the opened folders are mounted, as `/folders/<name>`. A folder that contains the app is never mounted. The names are the third column of `chat_history/folder-access.log` and may be edited. Without a working Docker nothing is run.
- `"free"`: the command runs directly on your computer, **with all your rights and no limits**. At your own risk.

Docker setup (Windows): install Docker Desktop (to choose folders: `"Docker Desktop Installer.exe" install --installation-dir="D:\Docker\App" --wsl-default-data-root="D:\Docker\Data"`), start it, check with `docker run --rm hello-world`.

`sandbox_packages` lists what the model may ask to install: `"name": ["apt packages"]` (Debian). Each installation is confirmed and rebuilds the image `soulchat-sandbox` from `sandbox/Dockerfile`; the build downloads directly, not through `proxy`. To start over, delete the `sandbox` folder and run `docker rmi soulchat-sandbox`. `sandbox_memory` limits the container.

## Replies that stop or loop

`max_steps` (tools.json) limits tool rounds in one reply, `0` = no limit; the chat says when it is reached. The same call repeated 5 times in a row stops the tools in any case. `model_options` (config.json) is passed to Ollama as is, for example `{"repeat_penalty": 1.1, "num_predict": 8000}` against endless thinking (`num_predict` limits thoughts and answer together; too small cuts long replies).

## Confirmations

The button **Approve all future** in a confirmation window works like `auto_approve` until `chat_history/approve-all.on` is deleted or **View -> Ask for confirmations again** is used. It does not cover commands without a sandbox (`"free"`).

## Folders remembered by Docker

`"docker_forget_shares": true` (tools.json): when the chat quits, the folders it added to Docker Desktop's *File sharing* list are removed from `%APPDATA%\Docker\settings-store.json`. **This stops Docker Desktop** (only if no containers are running). Folders that were in the list before are left alone.

## Context size

With `num_ctx` set, only as much of the newest history is sent (at most `history_max_chars`) as leaves room for the reply (`num_predict`) and for tools; the token count is estimated. During a long reply old tool results and thoughts are dropped from the request when it passes 70% of `num_ctx`. When the reply is done, everything from its first thought to the last is saved as one thought block.

## Music (ComfyUI + YuE2)

Copy `comfy_nodes/soulchat_audio.py` into `ComfyUI/custom_nodes` and restart ComfyUI. ComfyUI 0.36.0 or newer is needed for YuE2; lengths over 360 seconds need a version whose *YuE2 Generate Music* node accepts them (the tool asks the node for its limit). The tool `generate_audio` (server `comfy`) makes mp3 or flac; audio goes over the network only, no files stay in ComfyUI. Attached audio is kept in `chat_history/audio/reference`, results in `chat_history/audio/output`.

Models ([Comfy-Org/YuE2](https://huggingface.co/Comfy-Org/YuE2)):

- [checkpoints](https://huggingface.co/Comfy-Org/YuE2/tree/main/checkpoints): `yue2_3b_bf16.safetensors` (used by default) and/or `yue2_3b_int8_convrot.safetensors`
- [sheetsage2_bf16.safetensors](https://huggingface.co/Comfy-Org/YuE2/blob/main/audio_encoders/sheetsage2_bf16.safetensors), only for covers

```
ComfyUI/
└── models/
    ├── audio_encoders/
    │   └── sheetsage2_bf16.safetensors
    └── checkpoints/
        ├── yue2_3b_bf16.safetensors
        └── yue2_3b_int8_convrot.safetensors
```

To use the int8 checkpoint (or another file) set it in the server's settings in tools.json: `"env": { "COMFY_AUDIO_CHECKPOINT": "yue2_3b_int8_convrot.safetensors" }`. The encoder is set the same way with `COMFY_AUDIO_ENCODER`.

Workflows for ComfyUI itself (the chat does not need them): [text to music](https://drive.google.com/file/d/1E8kZj-7FOQo8zfZT0-KeJ2JXdsMdHCKC/view), [reference to music](https://drive.google.com/file/d/1SuStKYvSYs0PqbjVld5q9CrrecdmUUyn/view). Model page: [YuE](https://github.com/multimodal-art-projection/YuE).

The model may set `filename`, `max_duration` (10-900, default 120), `seed`, `steps`, `cfg`, sampling values and more; `generate_image` takes `filename` and `seed` too. A taken name gets a number: `name (2).mp3`.

## Tool frames, players and sound

Pictures and tracks made by tools appear in the reply as soon as the tool has answered, while the model is still thinking or writing. In a series (`items`) each one appears as soon as it is ready (MCP `notifications/progress`, stdio servers).

The save button of a picture or a track opens the folder used last time (pictures and music are remembered apart, in `chat_history/save-dirs.json`).

Every picture and track made by `generate_image` / `generate_audio` has an **ⓘ** button next to Save and Attach: it opens frames with the prompts and the settings actually used (with **copy**), hidden by default. They are saved in the history but not sent back to the model. For other MCP servers: a text content with `"annotations": { "audience": ["user"] }` is shown the same way (`_meta["soulchat/label"]` names the frame).

While something sounds, a pause button appears above the panel arrow, and for music also a loop box that plays all tracks of the chat one after another and a button that scrolls to the playing track. All players share one volume. The tray menu (Play / Pause / Stop) works with the speech or the music, whichever was started last. A bell rings (once, after the last queued message) when a reply that used tools is finished while the window is in the tray, minimized or not in focus (`"tool_done_sound": false` in config.json turns it off).

## Video memory and batches

With `free_vram_for_tools` (config.json, default on) the chat model is unloaded before a tool that needs the video memory and loaded again for the next step. Such tools say so themselves; for other MCP servers list them in the server's `"vram_tools"`. `generate_image` and `generate_audio` take up to 20 `items` in one call.

## Parser rules (parser-rules.json)

How a model reply is split into text / code / "Thoughts" blocks is described in **parser-rules.json** and implemented by `renderer/parser.js` (single left-to-right pass: once a thinking block is open, only its closing token is searched for, so fences, tags or the word `endthouts` inside the thoughts cannot break parsing).

The file is read at startup exactly like *config.json*: a *parser-rules.json* next to the exe (current working directory) overrides the built-in one, so regexes can be changed without rebuilding. If the external file is broken, the built-in one is used; a single broken regex is skipped with a warning in the console, the other rules keep working.

- Regexes are strings in the form `"/pattern/flags"` (double every backslash in JSON). Flag `g` is added automatically.
- `thoughts[]` - one entry per thinking format: `open`, `close`, `label`, optional `closeMode` (`"first"` by default, `"last"` = the last closing token before the next opening one), optional `orphanClose` (reply starts with thoughts and has only `</think>`), `enabled: false` to switch an entry off.
- `code` - fenced code. `{{fence}}` / `{{fenceChar}}` in `close` are substituted with the opening fence, so ```` ````markdown ```` may contain nested ``` blocks.
- `strip[]` - service tokens removed from plain text (`<|return|>`, `<end_of_turn>`, ...).
- `preprocess[]` - replacements applied to the raw text before parsing.
- `tables` - GitHub-style tables (`| a | b |`, a `|---|---|` row, then rows) are shown as real HTML tables; `:---`, `:---:`, `---:` set the column alignment. The look is set by the `.md-table` rules in index.html.
- `markdown[]` - simple `pattern -> replacement` rules for plain text (bold, headings, links, horizontal rule `---` -> `<hr>`, ...). Applied top to bottom; the replacement is a normal JS replace string (`$1`, `$2`, `$&`). Code and thought boxes are never touched.

### Thoughts in the prompt context

By default the thinking blocks of previous replies are **not** sent back to the model (they only eat context, and the chat history on disk is not changed). They are cut out with the same `thoughts[]` rules from parser-rules.json, before `history_max_chars` is applied. Set `"history_include_thoughts": true` in config.json to send them anyway.

## Contribution & License

Feel free to fork and modify for your own needs.

**If you want to support my work, you can donate via:**
- [DonationAlerts](https://www.donationalerts.ru/r/arsmeen)
- [StreamLabs](https://streamlabs.com/arsmeen#/ru)
- [PayPal](https://www.paypal.me/arsmarch)
- WebMoney: Z469771462654

---

**Note:** Do NOT commit your *config.json*, local SQLite/DB files, or private data(api keys).
