/* Single source of truth for RAW extensions: import, watched folder,
 * file-picker accept, retained-original upload, and EXIF parsing all
 * use this list so they can never drift apart. */
export const RAW_EXTENSIONS = [
  "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2",
  "pef", "srw", "x3f", "iiq", "3fr",
] as const;
export const isRawFilename = (name: string): boolean =>
  (RAW_EXTENSIONS as readonly string[])
    .includes((name.split(".").pop() || "").toLowerCase());
export const RAW_ACCEPT = RAW_EXTENSIONS.map((e) => `.${e}`).join(",");
