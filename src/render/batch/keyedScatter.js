/**
 * DX-ONEPATH: what a scattered record costs, in rows of its table rewritten densely. A keyed frame's changes reach the GPU
 * as records it scatters (a statics update, a texture update, a quad of poses: a draw of an instance each into the
 * texture on WebGL, a thread each on WebGPU) or as one contiguous upload of the table's rows they span (texSubImage2D on
 * WebGL, writeBuffer on WebGPU: a statics row a key, 48 bytes, or a quad of poses, 64), whichever costs less: the frame
 * goes dense once records x KEYED_SCATTER_COST reach the rows the upload would span. 8 from what the costs give: a dense
 * row is its bytes at upload speed (2 to 3 ns on the GPU at 20 GB/s), a scattered record an instance of a tiny instanced
 * draw (some 20 ns: the churn case's 75 000 statics updates cost the GPU 18 to 32 % of a 6 ms frame, R-2220) plus a
 * record's bytes, a fourth (a pose quad's) to a third (a statics row's) more than the row's. One constant for the statics
 * (InstancedSpriteBatch) and the poses (KeyedPoses), to be tuned by measurement.
 */
export const KEYED_SCATTER_COST = 8;
