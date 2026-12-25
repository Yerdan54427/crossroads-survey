"""NumPy inference equivalent of model_v5.Branch.eval() for the frozen V5 action head."""
import math

import numpy as np


# Same feature order and normalization as risk_model.features and model_v5.features.
def old_features(s):
    x=[int(s['kind']=='C'),*(float(s['arm']==i) for i in range(4)),s['green']/20,
       *[min(v,8)/3 for v in s['bins']],s['slow']/3,s['active_queue']/3,
       s['blocked']/4,s['transfer']/4,s['other_queue']/20,s['other_moving']/15,
       s['other_max']/80,s['last_cycle']/80,s['flow']/12,s['served']/12,
       s['approach_trend']/8,s['trend']/6,s['age']/60,s['proxy']/150,
       *[v/10 for v in s['competing']],*[v/60 for v in s['competing_age']],
       math.cos(s['phase_time']*2*math.pi/165),math.sin(s['phase_time']*2*math.pi/165)]
    return np.clip(np.array(x,dtype=np.float32),-4,4)


def features(s,stage):
    if stage=='scene':
        # Only intersection-level sensor data. Do not pass proposal, arm or action features.
        values=[x/d for k,d in [('queue',12),('waiting',80),('moving',10),('recent_in',10),
                ('recent_out',12),('delta',8),('residual',10)] for x in s[k]]
        values += [s['pending']/5,s['last_cycle']/80,sum(s['queue'])/24,
                   max(s['waiting'])/100,sum(s['recent_in'])/32,sum(s['recent_out'])/32]
    else:
        p=s['stop_score']
        values=list(old_features(s))+[min(p,1-p)*2,abs(p-.5)*2,
            min(s['closest'],12)/6,s['platoon']/4,s['pending']/5,sum(s['recent_in'])/32,
            sum(s['recent_out'])/32,s['residual'][s['arm']]/10,
            (s['transfer']-s['other_queue']/10)/3,s['transfer']*int(s['kind']=='H')/3]
    return np.clip(np.asarray(values,dtype=np.float32),-4,4)


def evaluate(weights, vector, x):
    z = (vector - vector.mean()) / np.sqrt(vector.var() + 1e-5)


    def linear(index, a):
        key = f"action.numeric.{index}"
        return weights[key + ".weight"] @ a + weights[key + ".bias"]

    hidden = linear(0, x)
    out = 0.16 * (weights["action.text.2.weight"] @ z) + linear(3, hidden / (1 + np.exp(-hidden)))
    if not np.isfinite(out).all():
        raise ValueError("动作预测头返回非有限值。")
    return float(out[0] * 250), float(1 / (1 + np.exp(-out[1])))
