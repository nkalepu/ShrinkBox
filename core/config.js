// Switches for the Ask ShrinkBox feature. Set ENABLE_ASK to false to hide it without removing code.
import { PROVIDERS } from './llm.js';

export const ENABLE_ASK = true;
export const ASK_DEFAULT_MODEL = PROVIDERS.gemini.defaultModel;
export const ASK_STEP_CAP = 8;
export const ASK_RETRY_CAP = 2;
