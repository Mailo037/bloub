// Speech models want plain samples, and only a page can read what the microphone recorded (WebM).
// So the window that sent the recording does it, see `audio:decode` in preload.cjs.
function createDecoder(ipcMain, limitMs = 60_000) {
  const waiting = new Map()
  let count = 0

  ipcMain.on('audio:decoded', (event, id, samples) => {
    const job = waiting.get(id)
    if (job && job.sender === event.sender) job.done(samples)
  })

  return (sender, recording) => new Promise((resolve, reject) => {
    const id = ++count
    const done = (samples) => {
      clearTimeout(timer)
      sender.removeListener('destroyed', done)
      waiting.delete(id)
      if (samples?.length) resolve(samples)
      else reject(new Error('Bloub could not read this recording.'))
    }
    const timer = setTimeout(done, limitMs)
    sender.once('destroyed', done)
    waiting.set(id, { sender, done })
    sender.send('audio:decode', id, recording)
  })
}

module.exports = { createDecoder }
