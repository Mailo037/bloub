// The process that holds the speech model. The engine starts it, and ends it to give the memory back.
const os = require('node:os')
const { createRequire } = require('node:module')
const { splitAtPauses, RATE } = require('./pauses.cjs')

// Electron's utility process, or a plain child process in the tests
const port = process.parentPort
const reply = (message) => (port ? port.postMessage(message) : process.send(message))

let recognizer = null
let maxSeconds = 30

function engine() {
  try {
    return require('sherpa-onnx-node')
  } catch (error) {
    // That package does not say why its native part fails to load. Asked directly, it does.
    let reason = error
    try { createRequire(require.resolve('sherpa-onnx-node'))(`sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`) } catch (native) { reason = native }
    throw Object.assign(new Error(String(reason?.message || reason)), { broken: true })
  }
}

function load({ dir, kind, files, maxSeconds: longest }) {
  const { OfflineRecognizer } = engine()
  // The engine gets names only, so letters like "ü" in the name of a Windows user can't confuse it.
  process.chdir(dir)
  const { tokens, ...model } = files
  // More than four threads make it slower on most PCs, and the rest of the PC needs some too.
  const numThreads = Math.max(1, Math.min(4, Math.ceil(os.availableParallelism() / 2)))
  recognizer = new OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { [kind]: model, tokens, numThreads, provider: 'cpu', debug: 0, ...(kind === 'transducer' && { modelType: 'nemo_transducer' }) }
  })
  maxSeconds = longest
}

function transcribe({ samples }) {
  return splitAtPauses(samples, maxSeconds).map((part) => {
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples: part, sampleRate: RATE })
    recognizer.decode(stream)
    return recognizer.getResult(stream).text.trim()
  }).filter(Boolean).join(' ')
}

function answer({ id, load: model, transcribe: recording }) {
  try {
    reply({ id, ok: true, text: model ? load(model) : transcribe(recording) })
  } catch (error) {
    reply({ id, ok: false, error: String(error?.message || error), broken: !!error?.broken })
  }
}

if (port) port.on('message', ({ data }) => answer(data))
else process.on('message', answer)
