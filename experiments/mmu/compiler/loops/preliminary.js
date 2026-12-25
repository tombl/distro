    // A void loop, a single backedge, up to two positive-stride load streams.
    // Each local is read directly or as (get + nonnegative constant). Its one
    // update has to execute on every path back to the header, after all loads.
    // A skipped or nonresident access must not raise a speculative fault.
    scanLoop(at,end) {
        const s=new Cursor(this.bytes,at+1,end);
        if (s.byte()!==VOID) return;
        const body=s.offset, ops=[], streams=new Map(), nesting=[], changes=[],edges=[];
        let back;
        for(let i=0;i<64&&!s.done;i++) {
            const pc=s.offset,x=s.byte(), o={pc,x};
            const prev=ops[i-1], b=ops[i-2], c=ops[i-3];
            if(x===END) {
                if (!nesting.length) {
                    if(!back || !streams.size || !ops.length) return;
                    let moving=false;
                    for (const [base,g] of streams) {
                        g.stride=0;
                        for(const u of changes)if(u.arg===base) {
                            if (g.stride || !u.stride || u.pc<g.last || u.pc>back.pc ||
                                (u.scope!==undefined && !back.path.includes(u.scope)))return;
                            g.stride=u.stride;moving=true;
                        }
                        if (g.extent+g.stride*(STRIP-1)>PAGE)return;
                    }
                    if(!moving) return;
                    return {start:at,body,end:pc,stop:s.offset,streams,ops,edges};
                }
                nesting.pop();
            } else if(x===IF || x===2) {
                if (s.byte()!==VOID)return;
                nesting.push(pc);
            } else if(x===0x0c||x===0x0d) {
                o.depth=s.u32();
                o.level=nesting.length;
                if(o.depth<o.level)return;
                if(o.depth===o.level){
                    if(back)return;
                    back=o;o.path=nesting.slice();
                }
                edges.push(o);
            } else if(x===0x20 || x===0x21 || x===0x22) {
                o.arg=s.u32();
                if(x!==0x20) {
                    if(prev?.x===ADD && b?.x===0x41 && b.arg>0 && b.arg<=256 &&
                        c?.x===0x20 && c.arg===o.arg)o.stride=b.arg;
                    o.scope=nesting.at(-1);
                    changes.push(o);
                }
            } else if(x===0x41) o.arg=s.i32();
            else if(x===0x42)s.skip_leb();
            else if(x>=0x28 && x<=0x35) {
                s.u32();o.offset=s.u32();o.access=scalar(x);
                let addr=prev,k=0;
                if(prev?.x===ADD&&b?.x===0x41&&b.arg>=0){addr=c;k=b.arg;}
                if(addr?.x!==0x20 || k+o.offset+o.access.width>PAGE)return;
                let g=streams.get(addr.arg);
                if(!g) {
                    if(streams.size===2)return;
                    streams.set(addr.arg,g={extent:0,slot:streams.size});
                }
                g.last=pc;g.extent=Math.max(g.extent,k+o.offset+o.access.width);
                addr.slot=g.slot;
            } else if(!(x===1 || x===0x1a || x===0x1b || (x>=0x45 && x<=0xc4)))return;
            o.stop=s.offset;
            ops.push(o);
        }
    }
    strip(w,r,pa,values,misses,branch) {
        if(!values.length)values.push(I32);
        const count=values[0]===I32?pa+2:pa+2+values.length;
        if(values[0]!==I32)values.push(I32);
        const budget=this.budget;
        for(const o of r.edges) if(o.depth>o.level)branch(o.depth-o.level-1,128);
        // Outer done, chunk header, miss. Tick before acquiring translations.
        w.op(2,VOID,LOOP,VOID).call(this.tick).op(2,VOID);
        for (const [base,g] of r.streams) {
            this.probe(w,base,count,g.extent+(STRIP-1)*g.stride,READ,misses);
            w.set(pa+g.slot);
        }
        w.i32(STRIP).set(count).op(LOOP,VOID,2,VOID); // fast, advance
        const copyBody=fast=>{
            let pos=r.body;
            for(const o of r.ops) {
                if(o.depth!==undefined && o.depth>o.level) {
                    w.copy(this.bytes,pos,o.pc).op(o.x).u32(o.depth+(fast?4:1));
                } else if(fast && o.slot!==undefined) {
                    w.copy(this.bytes,pos,o.pc).get(pa+o.slot);
                } else if(!fast && o.access) {
                    w.copy(this.bytes,pos,o.pc);
                    this.access(w,o.access,o.offset);
                } else continue;
                pos=o.stop;
            }
            w.copy(this.bytes,pos,r.end);
        };
        copyBody(true);
        w.op(0x0c,4,END); // fallthrough exits original loop
        w.get(count).i32(1).op(SUB).tee(count).op(EQZ,0x0d,2);
        // Preserve the original poll cadence. A real poll goes through the
        // outer header and reacquires every translation before another load.
        w.op(0x23).u32(budget).i32(1).op(0x46,0x0d,2);
        w.op(0x23).u32(budget).i32(1).op(SUB,0x24).u32(budget);
        for(const g of r.streams.values()) if(g.stride)
            w.get(pa+g.slot).i32(g.stride).op(ADD).set(pa+g.slot);
        w.op(0x0c,0,END,END);
        // A declined probe executes one original iteration in order, with
        // precise scalar helpers. Its backedge reacquires at the header.
        copyBody(false);
        w.op(END,END);
        this.totals.strips=(this.totals.strips||0)+1;
        this.totals.stripSites=(this.totals.stripSites||0)+r.ops.filter(o=>o.access).length;
    }
