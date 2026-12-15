// npm 11, pacote, libnpmdiff and node-gyp use the pre-v8 Node stream surface.
// The pinned tar implementation handles all paths, parsing and file I/O.
const { Duplex, Readable } = require("node:stream");
const { EventEmitter } = require("node:events");
const { Minipass } = require("minipass");
const upstream = require("tar-upstream");

function create(options = {}, files) {
  if (options.sync) return upstream.createSync(options, files);
  const result = upstream.create(options, files);
  if (options.file || options.f) return result;
  const stream = Readable.fromWeb(result);
  // libnpmdiff requests a complete buffer for an in-memory dependency.
  stream.concat = async () => Buffer.concat(await stream.toArray());
  return stream;
}

function extract(options = {}, files) {
  if (options.sync) return upstream.extractSync(options, files);
  if (options.file || options.f || options.input != null)
    return upstream.extract(options, files);
  const sink = Duplex.from(async (source) => {
    await upstream.extract({ ...options, input: source }, files);
  });
  // pacote waits for end, node-gyp uses pipeline and waits for finish.
  sink.once("finish", () => sink.emit("end"));
  return sink;
}

function list(options = {}, files) {
  if (options.file || options.f || options.input != null)
    return options.sync
      ? upstream.listSync(options, files)
      : upstream.list(options, files);
  // npm supplies the whole tarball to end() and reads the file list immediately.
  const result = new EventEmitter();
  const { onEntry, onReadEntry, onentry, filter, ...rest } = options;
  const visit = onEntry || onReadEntry || onentry;
  result.end = (input) => {
    try {
      upstream.listSync(
        {
          ...rest,
          input,
          onEntry(source) {
            const entry = Object.assign(new Minipass(), {
              path: source.path,
              mode: source.mode,
              type: source.type,
              size: source.size,
            });
            if (filter && !filter(entry.path, entry)) return;
            if (visit) visit(entry);
            // Metadata-only listings skip the body without buffering it.
            if (
              entry.flowing ||
              entry.listenerCount("data") ||
              entry.listenerCount("readable")
            )
              entry.end(Buffer.from(source.bytes()));
            else entry.end();
          },
        },
        files,
      );
      result.emit("end");
    } catch (error) {
      result.emit("error", error);
    }
    return result;
  };
  return result;
}

module.exports = {
  ...upstream,
  create,
  c: create,
  extract,
  x: extract,
  list,
  t: list,
};
