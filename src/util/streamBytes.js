/**
 * Bytes through a CompressionStream or a DecompressionStream (browsers, workers, Node 18+).
 * @param {ArrayBuffer | ArrayBufferView} bytes
 * @param {CompressionStream | DecompressionStream} stream
 * @returns {Promise<Uint8Array>}
 */
export async function streamBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
