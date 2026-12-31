# Makes the tiny model in this folder. It is built like Parakeet, weighs 3 KB and hears "hallo welt"
# in everything, so the tests can run the real engine without a download of several hundred MB.
# pip install onnx numpy && python tools/tiny-speech-model/make.py
import os
import numpy as np
import onnx
from onnx import helper as h, TensorProto as T, numpy_helper as nh
out = os.path.dirname(os.path.abspath(__file__))
D, H, V = 4, 8, 3   # tokens: 0 ▁hallo 1 ▁welt 2 filler, blank = 3
def save(name, nodes, i, o, init, meta=None, ext=False):
    m = h.make_model(h.make_graph(nodes, 'g', i, o, init), opset_imports=[h.make_opsetid('', 17)], ir_version=8)
    if meta: h.set_model_props(m, {k: str(v) for k, v in meta.items()})
    p = os.path.join(out, name)
    if ext: onnx.save_model(m, p, save_as_external_data=True, all_tensors_to_one_file=True, location='encoder.int8.weights', size_threshold=16)
    else: onnx.save_model(m, p)
vi = h.make_tensor_value_info
c = lambda n, a, t=np.int64: nh.from_array(np.array(a, dtype=t), n)
# encoder: [N,80,T] -> [N,D,T/8], the same for every sound
save('encoder.int8.onnx', [
  h.make_node('Slice', ['audio_signal', 's0', 's1', 'ax1'], ['cut']),
  h.make_node('Slice', ['cut', 's0t', 'big', 'ax2', 'step8'], ['small']),
  h.make_node('Mul', ['small', 'zero'], ['zeros']),
  h.make_node('Add', ['zeros', 'weights'], ['outputs']),
  h.make_node('Add', ['length', 'seven'], ['l7']), h.make_node('Div', ['l7', 'eight'], ['encoded_lengths']),
], [vi('audio_signal', T.FLOAT, ['N', 80, 'T']), vi('length', T.INT64, ['N'])],
   [vi('outputs', T.FLOAT, ['N', D, 'S']), vi('encoded_lengths', T.INT64, ['N'])],
   [c('s0', [0]), c('s1', [D]), c('ax1', [1]), c('s0t', [0]), c('big', [10**9]), c('ax2', [2]), c('step8', [8]), nh.from_array(np.zeros(1, np.float32), 'zero'),
    nh.from_array(np.ones((1, D, 1), np.float32), 'weights'), c('seven', [7]), c('eight', [8])],
   dict(vocab_size=V, normalize_type='per_feature', subsampling_factor=8, pred_rnn_layers=1, pred_hidden=H, feat_dim=80, model_type='EncDecRNNTBPEModel', version=1, model_author='test', url='parakeet-tdt', is_tdt=1, comment=''), ext=True)
# decoder: remembers the last token (one-hot over V+1 in the first D channels)
eye = np.eye(V + 1, D, dtype=np.float32)
save('decoder.int8.onnx', [
  h.make_node('Gather', ['eye', 'targets'], ['e']),            # [N,1,D]
  h.make_node('Transpose', ['e'], ['outputs'], perm=[0, 2, 1]),
  h.make_node('Identity', ['target_length'], ['prednet_lengths']),
  h.make_node('Identity', ['h'], ['states']), h.make_node('Identity', ['c'], ['cn']),
], [vi('targets', T.INT32, ['N', 'U']), vi('target_length', T.INT32, ['N']), vi('h', T.FLOAT, [1, 'N', H]), vi('c', T.FLOAT, [1, 'N', H])],
   [vi('outputs', T.FLOAT, ['N', D, 'U']), vi('prednet_lengths', T.INT32, ['N']), vi('states', T.FLOAT, [1, 'N', H]), vi('cn', T.FLOAT, [1, 'N', H])],
   [nh.from_array(eye, 'eye')])
# joiner: after blank comes 0, after 0 comes 1, then only blank. 5 durations behind the tokens (TDT).
M = np.full((D, V + 1 + 5), -5, np.float32)
M[3, 0] = 9; M[0, 1] = 9; M[1, 3] = 9; M[2, 3] = 9
M[:, V + 1 + 1] = 5   # always one frame further
save('joiner.int8.onnx', [
  h.make_node('Transpose', ['decoder_outputs'], ['d'], perm=[0, 2, 1]),
  h.make_node('MatMul', ['d', 'M'], ['m']), h.make_node('Unsqueeze', ['m', 'one'], ['outputs']),
], [vi('encoder_outputs', T.FLOAT, ['N', D, 'S']), vi('decoder_outputs', T.FLOAT, ['N', D, 'U'])],
   [vi('outputs', T.FLOAT, ['N', 1, 'U', V + 1 + 5])], [nh.from_array(M, 'M'), c('one', [1])])
open(os.path.join(out, 'tokens.txt'), 'w', encoding='utf8').write('▁hallo 0\n▁welt 1\nx 2\n<blk> 3\n')
