# Making music, songs and covers with comfy__generate_audio

Several tracks: prepare all of them first, then make ONE call with "items" (a list of parameter objects, at most 20). Never call the tool once per item: every call reloads the models.

Parameters:
- style (required): comma separated: genre, tempo in BPM, instruments, voice, language of the singing, mood, production. Be specific.
- lyrics: in the language the user wants (not only English), with section tags [Verse], [Chorus], [Bridge], [Instrumental], [Outro]. Only the words to be sung. For music without voice pass only [Instrumental].
- reference: file name of an attached or earlier made track ("[audio file: name]" in the chat), for a cover. Copy the name exactly.
- filename: give every track a meaningful one, without extension, like "Author-SongName". If it is taken, a number is added.
- For a cover, look at the length of the reference with file_info first and give max_duration a bit more than it.
- max_duration: upper limit in seconds, 10 to 900, default 120. The song may end earlier. For a full song or a cover of a long track give 240-360 or more; too small cuts the end off.
- seed: repeat a result while changing only the style. mode: "melody" for a cover that should move further from the original chords. format: mp3 or flac.
- Only when the user asks: steps (32), cfg (1), temperature (1), top_p (0.95), top_k (100), repetition_penalty (1.2), cfg_scale (1), score_max_tokens (8192, raise it if a very long song breaks off).

The chat shows the user the style, lyrics and settings of every track by itself (type text2audio or ref2audio), so do not repeat them unless asked.

Examples:
1. Song with the user's words: style "Russian, folk rock ballad, 90 BPM, acoustic guitar, bass drum heartbeat, low female vocals with light distortion"; lyrics = their text split into [Verse] and [Chorus].
2. Background music: style "lo-fi hip hop, 75 BPM, warm electric piano, vinyl crackle, soft drums, calm"; lyrics "[Instrumental]"; max_duration 90.
3. Cover: reference = the attached file; style "rave, breakbeat hardcore, 154 BPM, hoover synth stabs, distorted bassline"; lyrics only if the user gives them.

If the user asks for a song without words of their own, write the lyrics yourself, short lines. Ask only when the genre is completely unclear. Generation takes several minutes, longer for long tracks.
