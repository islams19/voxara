export type EngineKind = 'neural' | 'device';
export type VoiceAccent = 'US' | 'UK';
export type SigilTone = 'violet' | 'coral' | 'mint' | 'gold';

export interface VoiceDef {
  /** Kokoro voice id (also the .bin filename). */
  id: string;
  /** Friendly display name shown in the UI. */
  name: string;
  accent: VoiceAccent;
  gender: 'Female' | 'Male';
  accentLabel: string;
  vibe: string;
  sigil: SigilTone;
}

export const VOICES: VoiceDef[] = [
  { id: 'af_heart', name: 'Aria', accent: 'US', gender: 'Female', accentLabel: 'American', vibe: 'Warm & expressive', sigil: 'coral' },
  { id: 'af_bella', name: 'Bella', accent: 'US', gender: 'Female', accentLabel: 'American', vibe: 'Bright & articulate', sigil: 'gold' },
  { id: 'af_nicole', name: 'Nicole', accent: 'US', gender: 'Female', accentLabel: 'American', vibe: 'Soft & calm', sigil: 'mint' },
  { id: 'af_sarah', name: 'Sarah', accent: 'US', gender: 'Female', accentLabel: 'American', vibe: 'Clear & friendly', sigil: 'violet' },
  { id: 'af_sky', name: 'Sky', accent: 'US', gender: 'Female', accentLabel: 'American', vibe: 'Light & youthful', sigil: 'mint' },
  { id: 'am_michael', name: 'Michael', accent: 'US', gender: 'Male', accentLabel: 'American', vibe: 'Deep & reassuring', sigil: 'violet' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'US', gender: 'Male', accentLabel: 'American', vibe: 'Bold & confident', sigil: 'coral' },
  { id: 'am_onyx', name: 'Onyx', accent: 'US', gender: 'Male', accentLabel: 'American', vibe: 'Rich & cinematic', sigil: 'gold' },
  { id: 'am_puck', name: 'Puck', accent: 'US', gender: 'Male', accentLabel: 'American', vibe: 'Playful & lively', sigil: 'mint' },
  { id: 'bf_emma', name: 'Emma', accent: 'UK', gender: 'Female', accentLabel: 'British', vibe: 'Polished & refined', sigil: 'violet' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'UK', gender: 'Female', accentLabel: 'British', vibe: 'Elegant & warm', sigil: 'coral' },
  { id: 'bm_george', name: 'George', accent: 'UK', gender: 'Male', accentLabel: 'British', vibe: 'Distinguished', sigil: 'gold' },
];

export function getVoice(id: string): VoiceDef {
  return VOICES.find((v) => v.id === id) ?? VOICES[0];
}

export type SampleId = 'welcome' | 'story' | 'article' | 'lesson';

export interface SampleDef {
  id: SampleId;
  label: string;
  text: string;
}

export const SAMPLES: SampleDef[] = [
  {
    id: 'welcome',
    label: 'Welcome',
    text: "Hello, and welcome to Voxara. I'm Nova, your on-device speaking avatar. Type or paste any script here, choose a voice and a face, then press play. The neural voice runs entirely in your browser, so your words never leave this device. Go ahead — give me something worth saying.",
  },
  {
    id: 'story',
    label: 'Story',
    text: "The lighthouse had been dark for eleven winters when Mira finally climbed its spiral stairs. At the top, the great glass lens waited beneath a blanket of salt and dust, patient as a sleeping whale. She wiped a single pane clean. Far below, the harbor lights blinked like a constellation fallen into the bay.\n\nThat night, for the first time in a decade, the beam swept across the water. Ships adjusted their course. Fishermen looked up from their nets and smiled. And somewhere beyond the fog, a young captain wrote in her log: \"Saw the light at midnight. Turned for home.\"",
  },
  {
    id: 'article',
    label: 'Article',
    text: "Why do we dream? For centuries, philosophers treated dreams as messages from the gods, while early psychologists saw them as harmless noise from a resting brain. Modern neuroscience tells a richer story. During rapid eye movement sleep, the brain is nearly as active as it is when we are awake, replaying fragments of the day and weaving them into strange, vivid narratives.\n\nOne leading idea is that dreaming helps us process emotions. When you sleep, the brain may strip the sharp emotional edge from difficult memories while keeping the lesson inside them. That is why a problem that felt overwhelming at bedtime can seem manageable in the morning. Dreams may also support learning by strengthening new connections and clearing out details that no longer matter.\n\nResearchers still disagree about the details, and no single theory explains every dream. What is clear is that sleep is not a waste of time. It is an active, essential part of how we remember, heal, and make sense of our lives.",
  },
  {
    id: 'lesson',
    label: 'Lesson',
    text: "Today, let's explore how plants make food. The process is called photosynthesis, and it takes place mainly in the leaves. Inside leaf cells are tiny structures called chloroplasts, which contain a green pigment named chlorophyll.\n\nFirst, roots absorb water from the soil and carry it up through the stem. Meanwhile, tiny pores on the underside of each leaf, called stomata, take in carbon dioxide from the air. Using energy from sunlight, the plant combines these ingredients to produce glucose, a kind of sugar it uses for growth. Oxygen is released as a byproduct — the same oxygen we breathe.\n\nIn short, photosynthesis turns light, water, and carbon dioxide into chemical energy. It is the foundation of almost every food chain on Earth, and it is happening around us every single day.",
  },
];

export function getSample(id: string): SampleDef {
  return SAMPLES.find((s) => s.id === id) ?? SAMPLES[0];
}

export const LIMITS = {
  maxChars: 20000,
  maxChunkChars: 250,
  minChunkChars: 26,
  speedMin: 0.5,
  speedMax: 1.75,
  speedStep: 0.05,
  defaultSpeed: 1,
  defaultVolume: 80,
  defaultAvatar: 'nova',
  defaultVoice: 'af_heart',
} as const;

export interface Preferences {
  theme: 'dark' | 'light';
  avatar: string;
  voice: string;
  engine: EngineKind;
  speed: number;
  volume: number;
  filter: 'all' | 'us' | 'uk';
  deviceVoice: string;
}

export function loadPreferences(): Partial<Preferences> {
  try {
    const raw = localStorage.getItem('voxara.prefs.v1');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Preferences> = {};
    if (parsed.theme === 'dark' || parsed.theme === 'light') out.theme = parsed.theme;
    if (typeof parsed.avatar === 'string') out.avatar = parsed.avatar;
    if (typeof parsed.voice === 'string') out.voice = parsed.voice;
    if (parsed.engine === 'neural' || parsed.engine === 'device') out.engine = parsed.engine;
    if (typeof parsed.speed === 'number' && Number.isFinite(parsed.speed)) out.speed = parsed.speed;
    if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) out.volume = parsed.volume;
    if (parsed.filter === 'all' || parsed.filter === 'us' || parsed.filter === 'uk') out.filter = parsed.filter;
    if (typeof parsed.deviceVoice === 'string') out.deviceVoice = parsed.deviceVoice;
    return out;
  } catch {
    return {};
  }
}

export function savePreferences(prefs: Preferences): void {
  try {
    // Only harmless UI preferences are stored — never the user's script or audio.
    localStorage.setItem('voxara.prefs.v1', JSON.stringify(prefs));
  } catch {
    /* Storage can be unavailable in private mode; preferences simply won't persist. */
  }
}
