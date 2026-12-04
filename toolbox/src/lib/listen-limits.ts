/** The limits of listening in one sweep: per file, and over the run. A file beyond them gets a row that says it was not examined, and why. */
export const LISTEN_LIMITS = {
  /** Different files listened to in one run. */
  maxFiles: 20,
  /** Wall time for one file: fetching, ffmpeg and whisper (these two at the same time). */
  fileMs: 8 * 60_000,
  /** Wall time for all files of the run. */
  runMs: 40 * 60_000,
  /** Bytes fetched over all files of the run. */
  runBytes: 1024 * 1024 * 1024,
  /** Below this time left, a next file is not begun. */
  leastMs: 60_000,
};
