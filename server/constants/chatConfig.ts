export const CHAT_CONFIG = {
  /** How long a message is kept */
  KEEP_DAYS: 30,
  /** The longest message taken, in characters */
  MAX_LENGTH: 500,
  /** The most messages kept of one device, so no one phone can fill the file */
  MAX_PER_DEVICE: 300,
} as const;
