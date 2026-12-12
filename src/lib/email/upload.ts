/**
 * Puts a picture somewhere a buyer's mail client can fetch it.
 *
 * Emails reference images by URL; nothing is attached. So an uploaded
 * picture goes to the public `email-assets` bucket and the block stores its
 * public URL — see the migration for why public, and why never overwritten.
 */

import { supabase, supabaseConfigured } from "../supabase";

export const EMAIL_IMAGE_BUCKET = "email-assets";

/** Matches the bucket's own limit, checked here so the error is readable. */
export const MAX_EMAIL_IMAGE_BYTES = 5 * 1024 * 1024;

const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Why a file can't be used, or nothing if it can. */
export function emailImageProblem(file: Pick<File, "type" | "size">): string | undefined {
  if (!TYPES[file.type]) return "Use a JPG, PNG, GIF or WebP picture. Most mail clients won't show other formats.";
  if (file.size > MAX_EMAIL_IMAGE_BYTES) {
    return "That picture is over 5 MB. Large images load slowly and push emails into spam — please resize it first.";
  }
  return undefined;
}

/** Uploads one picture and returns the public URL to put in the block. */
export async function uploadEmailImage(file: File): Promise<string> {
  const problem = emailImageProblem(file);
  if (problem) throw new Error(problem);

  if (!supabaseConfigured) {
    throw new Error("Uploading needs the database connected. Paste an image URL instead for now.");
  }

  const now = new Date();
  const month = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}`;
  const path = `${month}/${crypto.randomUUID()}.${TYPES[file.type]}`;

  const { error } = await supabase.storage.from(EMAIL_IMAGE_BUCKET).upload(path, file, {
    contentType: file.type,
    cacheControl: "31536000",
    upsert: false,
  });
  if (error) throw new Error(`Upload failed: ${error.message}`);

  return supabase.storage.from(EMAIL_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}
