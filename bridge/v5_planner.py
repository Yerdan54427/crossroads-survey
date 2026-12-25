"""Offline natural-language timing experiment. Only local libsumo receives actions."""
import json,time
from pathlib import Path
from collections import Counter
from nl_intent import ARMS,MAX,CN,FIX,Goal,Invalid
from scene_v5 import policy,init_run,sim,action,observe,read,digest,OUT,DATA,END,WARM,ORDER,MIN_G,MAX_G
from joint_v3 import gate_check,GATES
from flow_v5 import activate

def key(s):return json.dumps(s,sort_keys=True,separators=(',',':'))
def summary(c):
    return dict(wait=c.cost[0],arms=c.arm_cost.copy(),passed=sum(c.passes),tail=c.queue.copy(),
                aged=c.aged,long=c.cost[2],active=sum(map(len,c.active)),pending=len(sim.simulation.getPendingVehicles()))
def diff(a,b):
    return {k:([i-j for i,j in zip(a[k],b[k])] if k=='arms' else a[k] if k in ('tail','active','pending') else a[k]-b[k]) for k in a}
def phases(steps):
    # [elapsed after warm-up, arm, current green, switched, reference action, reason]
    spans=[]
    for t,arm,g,stop,base,why in steps:
        if stop:
            spans.extend([[t,t+3,arm,'y'],[t+3,t+5,arm,'r']])
        elif spans and spans[-1][2:]==[arm,'g'] and spans[-1][1]==t:
            spans[-1][1]+=5
        else:spans.append([t,t+5,arm,'g'])
    return spans
def bounds(seed,start,g):
    if type(seed)!=int or not 78000000<=seed<78000120:raise Invalid('请选择清单中的测试车流。')
    if type(start)!=int or start%5 or start<0 or start+g.duration>END-WARM:
        raise Invalid('开始时间须为 5 秒的整数倍，开始与持续时间之和不能超过 27 分 30 秒。')
    return start+g.duration,min(END-WARM,start+g.duration+60)

def swaps(trace,goal,start,end):
    """Move one boundary by 5 s. The next boundary stays fixed, so cycle length is unchanged."""
    result={}
    stops=[(t-WARM,ARMS[ORDER[j]],g) for t,j,g,_,sw,_,_ in trace if sw]
    for (t,a,g), (nt,b,other) in zip(stops,stops[1:]):
        if t<start+5 or nt>=end:continue
        for sign,recipient,donor,rg,dg in ((-1,b,a,other,g),(1,a,b,g,other)):
            if recipient not in goal.arms or donor in goal.arms:continue
            if rg+5>MAX[recipient] or dg-5<10:continue
            result[f'shift_{t}_{donor}{recipient}']={t:False,t+sign*5:True}
    if len(result)>6:
        keys=list(result)
        result={keys[round(j*(len(keys)-1)/5)]:result[keys[round(j*(len(keys)-1)/5)]] for j in range(6)}
    return result

class Planner:
    def __init__(self,triple,local_score=None):
        activate('yield')
        self.triple=triple
        if local_score is None:
            from model_v5 import predict,HEAD,ADAPTER
            self.score=lambda obs:predict(self.triple,[obs],'action')[0]
        else:
            from scene_v5 import CK
            HEAD,ADAPTER=CK/'scene_head.safetensors',CK/'scene_adapter'
            self.score=local_score
        self.actor=policy()
        self.cache={}
        self.streams={r['seed']:r for r in read(OUT/'test/streams.json')}
        frozen=read(OUT/'freeze.json')['weights']
        assert digest(HEAD)==frozen['heads'] and digest(ADAPTER/'adapter_model.safetensors')==frozen['lora']
        assert tuple(MAX[ARMS[i]] for i in ORDER)==tuple(MAX_G)
    def run(self,goal,seed,start=0):
        end,finish=bounds(seed,start,goal)
        record=read(OUT/'test/action'/f'{seed}.json')
        route=DATA/'test'/f'{seed}.rou.xml'
        assert digest(route)==record['demand_hash']==self.streams[seed]['demand_hash']
        # Predictions are reusable only for an identical state under the same frozen head.
        self.cache={key(e['obs']):(e['gain'],e['risk']) for e in record['events']}
        return self._compare(route,record,goal,seed,start,end,finish)

    def live(self,route,goal,seed,start=0):
        """Compute the reference on this exact route instead of using a frozen test trace."""
        end,finish=bounds(seed,start,goal)
        record=dict(case=self.streams[seed]['case'],demand_hash=digest(route),trace=[],events=[])
        self.cache={}
        try:
            base=self._drive(route,seed,None,goal,'base',start,end,finish,{},None,record)
        finally:
            if sim.isLoaded():sim.close()
        result=self._compare(route,record,goal,seed,start,end,finish,base)
        return result,record

    def _compare(self,route,record,goal,seed,start,end,finish,baseline=None):
        nominal={k:[] for k in ARMS}
        for t,j,g,_,sw,_,_ in record['trace']:
            if sw:nominal[ARMS[ORDER[j]]].append(g)
        targets=[ARMS.index(k) for k in goal.arms] or list(range(4))
        choices=['base']
        variants=swaps(record['trace'],goal,start,end) if goal.mode=='priority' else {}
        if goal.mode=='priority':choices+=['hold','early','both',*variants]
        elif goal.mode=='efficiency':choices+=['clear','demand','ppo']
        elif goal.mode!='base':choices+=[goal.mode]
        rows=[]
        for name in choices:
            try:
                if name=='base' and baseline is not None:r=baseline
                else:r=self._drive(route,seed,record,goal,name,start,end,finish,nominal,variants.get(name))
            finally:
                if sim.isLoaded():sim.close()
            assert not rows or rows[0]['initial']==r['initial']
            rows.append(r)
        winner=select(rows,goal,targets)
        base=rows[0];output=rows[winner]
        for r in rows:
            assert r['metrics']['wait']==sum(r['metrics']['arms'])
        cards=[{k:r[k] for k in ('name','score','eligible','reason','metrics','target_wait','changes','green','max_wait','fresh','reviews')} for r in rows]
        answer=dict(seed=seed,case=record['case'],route_hash=record['demand_hash'],start=start,end=end,finish=finish,
            goal=goal.json(),choice=winner,variants=cards,base=base,plan=output,
            saved=base['metrics']['wait']-output['metrics']['wait'],target_saved=base['target_wait']-output['target_wait'],
            after_saved=base['with_recovery']['wait']-output['with_recovery']['wait'],
            changed=base['steps']!=output['steps'],controller='V5 action',model='Qwen2.5-7B-Instruct')
        return answer

    def _drive(self,path,seed,ref,goal,name,start,end,finish,nominal,swap,capture=None):
        c=init_run(path,seed)
        seen=False;last=-999
        fresh=reviews=changes=limited=0
        visits=Counter()
        steps=[];samples=[];edits=[]
        maxwait=[0]*4
        green=[0]*4
        first_stop=None
        while c.clock<WARM+finish:
            t=c.clock-WARM
            if t==start:
                initial=summary(c)
                samples.append([t,*c.queue,0,0])
            j=c.phase;idx=ORDER[j];arm=ARMS[idx];g=c.green
            if swap and start<=t<end:
                # Play the frozen V5 timetable with just this 5-second transfer.
                base=bool(ref['trace'][t//5][4])
                stop=swap.get(t,base)
                assert (not stop or g>=MIN_G[j]) and (stop or g<MAX_G[j])
                sw=c.tick(stop)
                assert bool(sw)==stop
                if sw:seen=False;first_stop=None
                steps.append([t,arm,g,sw,int(base),'shift' if stop!=base else ''])
                if stop!=base:
                    changes+=1
                    edits.append([t,arm,g,'switch' if sw else 'extend','shift'])
                if not sw:green[idx]+=5
                maxwait=[max(i,k) for i,k in zip(maxwait,c.longest)]
                samples.append([t+5,*c.queue,c.cost[0]-initial['wait'],sum(c.passes)-initial['passed']])
                if t+5==end:
                    assert changes==2
                    metrics=diff(summary(c),initial)
                    last=max([e['t'] for e in ref['events'] if e['decision']!='P' and e['t']<c.clock and e['t']-WARM not in swap]+[-999])
                    seen=any(c.clock-c.green<=e['t']<c.clock for e in ref['events']) if c.green else False
                continue
            prop=action(self.actor,c)
            base=prop
            obs=observe(self.actor,c,prop,seen)
            picked=False
            if obs is not None:
                k=key(obs)
                if k not in self.cache:
                    self.cache[k]=self.score(obs)
                    fresh+=1
                if t>=start:reviews+=1
                picked,why_gate=gate_check('gated',GATES['moderate'],obs,self.cache[k],c.clock,last)
                if capture is not None:
                    gain,risk=self.cache[k]
                    capture['events'].append(dict(t=c.clock,decision=obs['kind'] if picked else 'P',
                        proposal=int(prop),gain=gain,risk=risk,reason=why_gate,arm=arm))
                if picked:base=not prop
                seen=True
            active=start<=t<end
            if base and first_stop is None:first_stop=g
            stop=base;why=''
            if active and MIN_G[j]<=g<MAX_G[j]:
                if name=='fixed':
                    stop=g>=FIX[arm];why='fixed'
                elif name=='ppo':
                    stop=prop;why='ppo'
                elif name in ('add','cut','set') and arm in goal.arms:
                    if name=='set':
                        desired=goal.seconds
                    else:
                        visit=visits[arm]
                        if visit>=len(nominal[arm]):
                            raise Invalid('此车流末段缺少对应的完整绿灯记录，请缩短控制时段。')
                        wanted=nominal[arm][visit]+(1 if name=='add' else -1)*goal.seconds
                        desired=max(MIN_G[j],min(MAX_G[j],wanted))
                        if desired!=wanted and g==MIN_G[j]:limited+=1
                    stop=g>=desired;why=name
                elif name in ('early','hold','both','clear','demand'):
                    v=c.sense()
                    own=arm in goal.arms
                    others=max(c.longest[i] for i in range(4) if i!=idx)
                    near=sum(v['approach'][1:3])+v['slow']
                    level={'low':1,'normal':2,'high':3}[goal.strength]
                    if name in ('hold','both') and own and base and first_stop is not None:
                        if g<first_stop+5*level and others<105 and (near or c.queue[idx]):
                            stop=False;why='extend_target'
                    if name in ('early','both') and not own and not base:
                        q=max(c.queue[ARMS.index(a)] for a in goal.arms)
                        lag=max(c.longest[ARMS.index(a)] for a in goal.arms)
                        if (q>=max(2,6-level) or lag>65) and c.queue[idx]<=level and v['slow']<=level+1 and near<=2*level:
                            stop=True;why='release_earlier'
                    if name=='clear' and not base and not c.queue[idx] and not near and sum(c.queue)>3:
                        stop=True;why='clear'
                    if name=='demand' and base and others<75 and near>=2 and g<first_stop+5:
                        stop=False;why='demand'
            if not MIN_G[j]<=g<MAX_G[j]:assert stop==prop
            if picked and stop==base:last=c.clock
            sw=c.tick(stop)
            assert bool(sw)==bool(stop)
            if sw:
                visits[arm]+=1
                seen=False;first_stop=None
            if capture is not None:
                capture['trace'].append([WARM+t,j,g,int(prop),sw,sum(c.queue),c.cost[0]])
            elif t<start or name=='base':
                assert ref['trace'][t//5]==[WARM+t,j,g,int(prop),sw,sum(c.queue),c.cost[0]],('reference mismatch',t)
            if t>=start:
                steps.append([t,arm,g,sw,int(base),why if stop!=base else ''])
                if stop!=base:
                    assert active
                    changes+=1
                    edits.append([t,arm,g,'switch' if sw else 'extend',why])
                if active:
                    if not sw:green[idx]+=5
                    maxwait=[max(i,k) for i,k in zip(maxwait,c.longest)]
                samples.append([t+5,*c.queue,c.cost[0]-initial['wait'],sum(c.passes)-initial['passed']])
            if t+5==end:
                metrics=diff(summary(c),initial)
        assert c.clock==WARM+finish and c.collisions==c.teleports==0
        assert len(steps)==(finish-start)//5 and all(not r[5] for r in steps if r[0]>=end)
        return dict(name=name,initial=initial,metrics=metrics,with_recovery=diff(summary(c),initial),steps=steps,spans=phases(steps),
          samples=samples,edits=edits,changes=changes,green=green,max_wait=maxwait,limited=limited,
          fresh=fresh,reviews=reviews,collisions=c.collisions,teleports=c.teleports)

def select(rows,g,targets):
    base=rows[0];b=base['metrics']
    weight={'low':1,'normal':3,'high':5}[g.strength] if g.mode=='priority' else 0
    def target(r):return sum(r['metrics']['arms'][i] for i in targets)
    for r in rows:
        m=r['metrics'];r['target_wait']=target(r)
        r.update(score=m['wait']+weight*target(r),eligible=True,reason='ok')
        if r is base:continue
        if g.mode in ('priority','efficiency'):
            loss=r['with_recovery']['wait']-base['with_recovery']['wait']
            if target(r)>=target(base):reason='no_improvement'
            elif m['wait']>b['wait']*1.08 or loss>max(60,.08*base['with_recovery']['wait']):reason='network_cost'
            elif any(r['max_wait'][i]>max(105,base['max_wait'][i]+15) for i in range(4) if i not in targets):reason='other_wait'
            elif r['score']>=base['score']:reason='weighted_cost'
            else:reason='ok'
            r.update(eligible=reason=='ok',reason=reason)
    if g.mode in ('set','add','cut','fixed'):return 1
    return min((i for i,r in enumerate(rows) if r['eligible']),key=lambda i:(rows[i]['score'],rows[i]['changes']))
