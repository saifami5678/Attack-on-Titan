/** The people to choose from. Each name is also the name of a file in public/assets/models. */
export const CHARACTERS = ['woman', 'man'] as const;
export type Character = (typeof CHARACTERS)[number];

export const CHARACTER_LABELS: Readonly<Record<Character, string>> = { woman: 'Woman', man: 'Man' };
