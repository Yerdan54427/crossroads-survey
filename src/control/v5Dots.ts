import type {Network} from '../sumo3d/network';
import type {Replay} from '../sumo3d/replay/data';
import {makePath} from './v5Path';
const K:Record<string,Replay['bodies'][number]>={car:['car',4.6,1.8],dump:['truck',9,2.5],bus:['bus',11,2.5],
  van:['van',5.5,2],bike:['car',2,.7],trike:['car',2.6,1.2],covered:['car',2.8,1.2]};
export function makeDots(net:Network,start:number,finish:number){
  const ids=new Map<string,number>(),bodies:Replay['bodies']=[];
  const convert=(trips:[string,string,number,number,number[]][]):Replay['frames']=>{
    const frames:Replay['frames']=[];for(let t=start;t<=finish;t++)frames.push([t,[]]);
    for(const [id,type,index,t0,codes] of trips){
      const body=K[type]??K.car!,pose=makePath(net,id,index);
      let n=ids.get(id);if(n===undefined){n=bodies.length;ids.set(id,n);bodies.push(body);}
      let px=0,py=0;for(let i=0;i<codes.length;i++){
        const [x,y,yaw]=pose(codes[i]!,body[1]),v=i?Math.hypot(x-px,y-py):0;px=x;py=y;
        const t=t0+i;if(t>=start&&t<=finish)frames[t-start]![1].push([n,x,y,yaw,v]);
      }
    }
    return frames;};
  return {bodies,convert};
}
