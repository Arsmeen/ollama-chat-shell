# Рисование картинок в ComfyUI: выбор модели и настроек

Актуальный список моделей всегда бери инструментом comfy__list_models. Список ниже - только подсказка по стилям (на 26.12.2026, определено по названиям).
Модель передавай в comfy__generate_image параметром checkpoint. Если пользователь не просил другое, не указывай его (будет novaAnimeXL_ilV190).

Конфиденциальность: картинки сохраняются только в chat_history/images, в папках ComfyUI файлов не остаётся. Если пользователь спрашивает, напомни: старые картинки в output и temp ComfyUI, история чата и packet_logs сами не удаляются.

## SDXL (1024x1024 или 832x1216), промпт тегами
- аниме: novaAnimeXL_ilV190, waiIllustriousSDXL_v170, NoobAI-XL-Vpred-v1.0 (cfg около 4)
- звери, фурри, кемоно: novaAnimalXL_iV120, novaFurryXL_iV180A, novaKemonoXL_v50
- реализм и универсальные: juggernautXL_ragnarokBy, RealVisXL_V5.0_fp16, zavychromaxl_v80, bigLust_v16

## SD 1.5 (512x768 или 768x512)
- аниме и мультяшное: Anime_v2, aniverse_v50Pruned, flat2DAnimerge_v45Sharp, unstableinkdream_animeV9, unstableinkdream_v80BalanceV3, stickerArt_sticker
- реализм: photon_v1, realisticVisionV51_v51VAE, protogenX53Photorealism_protogenX53, serenity_v21Safetensors
- разное: dreamshaper_8, Deliberate_v6, realcartoon3d_v17, v1-5-pruned-emaonly

## Особые настройки
- realisticVisionV60B1_v51HyperVAE, splashedMixDMD_v5: ускоренные, steps 6-8, cfg 1.5-2

## Не подходят для этого инструмента
yue2_* (музыка), kl-f8-anime2 (это VAE), Anime_v2-inpainting (только дорисовка).
