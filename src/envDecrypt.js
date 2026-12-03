const crypto = require('node:crypto');

// Env secrets are base64 of: 16-byte IV || AES-128-CBC ciphertext (PKCS#7 padded).
// The key is base64 of 16 bytes.

function getSecondStackFrame() {
  const oldPrepare = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, frames) => frames;
  const err = new Error();
  Error.captureStackTrace(err, getSecondStackFrame);
  const [caller, second] = err.stack;
  Error.prepareStackTrace = oldPrepare;
  if (!second) return null;
  return second.getFileName() + " " + second.getLineNumber() + ", " + second.getColumnNumber()
}

function envDecrypt(key, ciphertext) {
  // which file asked for a secret; off unless ENV_DEBUG=1, it fills the console otherwise
  if (process.env.ENV_DEBUG === '1') console.log("[env req] ", getSecondStackFrame())
  if (key == null) {
    throw new Error("envDecrypt error: `key` is null or undefined");
  }
  if (ciphertext == null) {
    throw new Error("envDecrypt error: `ciphertext` is null or undefined");
  }
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("envDecrypt error: `key` must be a non-empty Base64 string");
  }
  if (typeof ciphertext !== "string" || ciphertext.trim() === "") {
    throw new Error("envDecrypt error: `ciphertext` must be a non-empty Base64 string");
  }

  const keyBytes = Buffer.from(key, 'base64');
  const cipherBuf = Buffer.from(ciphertext, 'base64');
  if (keyBytes.length !== 16) {
    throw new Error("envDecrypt error: `key` must decode to 16 bytes");
  }
  if (cipherBuf.length < 32 || cipherBuf.length % 16 !== 0) {
    throw new Error("envDecrypt error: `ciphertext` must be an IV plus at least one 16-byte block");
  }

  const decipher = crypto.createDecipheriv('aes-128-cbc', keyBytes, cipherBuf.subarray(0, 16));
  return Buffer.concat([decipher.update(cipherBuf.subarray(16)), decipher.final()]).toString('utf8');
}

module.exports = envDecrypt;
