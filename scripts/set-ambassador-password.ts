// Sets the password of ambassadors.html. Run after changing it:
//   bun scripts/set-ambassador-password.ts
// The password lives outside this public repo and must never be committed: ~/.config/taboost/ambassador-password.txt
import { homedir } from "node:os";
import { join } from "node:path";

const password = (await Bun.file(join(homedir(), ".config", "taboost", "ambassador-password.txt")).text()).trim();
if (password.length < 14) throw new Error("Use a password of 14+ characters: the encrypted text is public, so a short one can be guessed.");

const enc = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as Uint8Array).toString("base64");
const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 600000;
const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode("ok"));

const page = join(import.meta.dir, "..", "ambassadors.html");
const html = await Bun.file(page).text();
const line = /^var LOCKED=.*$/m;
if (!line.test(html)) throw new Error("LOCKED line not found in ambassadors.html");
await Bun.write(page, html.replace(line, () => `var LOCKED=${JSON.stringify({ iter, salt: b64(salt), iv: b64(iv), data: b64(data) })};`));
console.log("ambassadors.html updated");
