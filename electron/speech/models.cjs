// The speech models for this PC. Every file is pinned to one revision, with its size and checksum,
// so nobody gets a file that was changed later. The first model is the recommended one.
//
// Hugging Face lists a SHA-256 for large files only. For the small ones there is the id that git
// gives them, which is a checksum of the content too.
const from = (repo, revision) => (name, size, check) => ({ name, size, ...check, url: `https://huggingface.co/${repo}/resolve/${revision}/${name}` })
const parakeet = from('csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8', '402e1190ce85b9793118ee223db21fb0d12f52db')
const whisper = from('csukuangfj/sherpa-onnx-whisper-small', '8f3c18b358db4d1f2fc1eae49d75cd20989e4309')

const MODELS = [
  {
    // NVIDIA's Parakeet TDT 0.6B v3, trained further by Moondream ("Parakeet Ultra"). CC BY 4.0.
    id: 'parakeet',
    name: 'Parakeet',
    about: 'Best choice. German, English and 23 more languages of Europe.',
    kind: 'transducer',
    maxSeconds: 60,
    parts: { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt' },
    files: [
      parakeet('tokens.txt', 93939, { gitId: 'fc43e1c723e262df60b70e1919614417162d1fe2' }),
      parakeet('joiner.int8.onnx', 6355277, { sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2' }),
      parakeet('decoder.int8.onnx', 11845274, { sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922' }),
      parakeet('encoder.int8.onnx', 652282345, { sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3' })
    ]
  },
  {
    // OpenAI's Whisper small, for everybody whose language Parakeet does not know. MIT.
    id: 'whisper-small',
    name: 'Whisper',
    about: 'About 100 languages, also outside of Europe. Makes more mistakes.',
    kind: 'whisper',
    // It hears 30 seconds at a time and forgets the rest.
    maxSeconds: 28,
    parts: { encoder: 'small-encoder.int8.onnx', decoder: 'small-decoder.int8.onnx', tokens: 'small-tokens.txt' },
    files: [
      whisper('small-tokens.txt', 816730, { gitId: 'a4edf0b719c10d28cd83f8c294449f99ff5d5dc0' }),
      whisper('small-encoder.int8.onnx', 112442483, { sha256: '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9' }),
      whisper('small-decoder.int8.onnx', 262226114, { sha256: 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee' })
    ]
  }
]

module.exports = { MODELS }
