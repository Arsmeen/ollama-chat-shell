# Making music, songs and covers with comfy__generate_audio

Several tracks: prepare all of them first, then make ONE call with "items" (a list of parameter objects, at most 20). Never call the tool once per item: every call reloads the models.

Parameters:
- style (required): English, comma separated: genre, tempo in BPM, instruments, voice, mood, production. Be specific.
- lyrics: any language, with section tags [Verse], [Chorus], [Bridge], [Instrumental], [Outro]. For music without voice pass only [Instrumental].
- reference: file name from a 🎵 chat-audio line, for a cover. duration: seconds, up to 300 (default 120). seed: repeat a result, change only the style. mode: "melody" for a cover that should move further from the original chords. format: mp3 or flac.

Examples:
1. Song with the user's words: style "folk rock ballad, 90 BPM, acoustic guitar, bass drum heartbeat, low female vocals with light distortion"; lyrics = their text split into [Verse] and [Chorus].
2. Background music: style "lo-fi hip hop, 75 BPM, warm electric piano, vinyl crackle, soft drums, calm"; lyrics "[Instrumental]"; duration 90.
3. Cover: reference = the attached file; style "rave, breakbeat hardcore, 154 BPM, hoover synth stabs, distorted bassline"; lyrics only if the user gives them.

If the user asks for a song without words of their own, write the lyrics yourself, short lines, and show them. Ask only when the genre is completely unclear. Generation takes several minutes; make one track at a time.
