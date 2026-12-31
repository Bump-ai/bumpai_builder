const ADJECTIVES = [
  "Cosmic", "Radiant", "Velvet", "Lucid", "Golden", "Silent", "Crimson", "Azure",
  "Nimble", "Stellar", "Frosted", "Amber", "Electric", "Quantum", "Wandering",
];

const NOUNS = [
  "Falcon", "Harbor", "Compass", "Ember", "Meadow", "Circuit", "Beacon", "Willow",
  "Summit", "Lantern", "Canyon", "Orbit", "Cascade", "Prairie", "Nebula",
];

/** Generates a friendly project name like "Cosmic-Falcon-4821". */
export function generateProjectName(): string {
  const a = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const n = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const num = Math.floor(Math.random() * 10000);
  return `${a}-${n}-${num}`;
}
