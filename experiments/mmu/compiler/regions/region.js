    // A window starts on a local.get or local.tee, and cannot consume values
    // from the prefix. Each address producer must go ONLY to a memory operand.
    // No address, even in an unreachable arm, may escape to guest code.
    region(start, end, maxSteps, voidLabels) {
        if (maxSteps < 4) return;
        const scan = new Cursor(this.bytes, start, end);
        const firstOp = scan.byte(), firstBase = scan.u32(), rest = scan.offset;
        if (rest >= end) return;
        const next = this.bytes[rest];
        if (!(next >= 0x28 && next <= 0x3e || next === 0x20 || next >= 0x41 && next <= 0x44)) return;
        const stack = [{ base:firstBase, start, end:rest }];
        const changed = new Set(), events = [], bases = new Set();
        let sites = 0, best, lastSite = 0, chosen = 0;
        for (let step=2;step<=Math.min(40, maxSteps) && !scan.done;step++){
            const at=scan.offset, op=scan.byte();
            if (op === 0x20) {
                const base=scan.u32();
                stack.push(changed.has(base)?0:{base,start:at,end:scan.offset});
            } else if (op === 0x21 || op === 0x22) {
                if (!stack.length)break;
                changed.add(scan.u32());
                stack.pop();
                if (op===0x22)stack.push(0);
            } else if (op >= 0x41 && op <= 0x44) {
                if (op<=0x42)scan.skip_leb();else scan.skip(op===0x43?4:8);
                stack.push(I32-(op-0x41));
            } else if (op===0x1a) {
                if (!stack.length) break;
                stack.pop();
            } else if (op===0x0d && EXTENDED) {
                const depth=scan.u32();
                if (!stack.length || depth>=voidLabels.length || !voidLabels[voidLabels.length-1-depth]) break;
                stack.pop();
                events.push({at,end:scan.offset,depth,step});
            } else if (op>=0x28 && op<=0x3e){
                const access=scalar(op);
                scan.u32();
                const offset=scan.u32();
                if (access.write)stack.pop();
                const addr=stack.pop();
                if (!addr || typeof addr!=="object" || (!sites && addr.start!==start)) break;
                if (offset+access.width>PAGE)break;
                bases.add(addr.base);
                if (bases.size>(EXTENDED?2:1))break;
                if(!access.write)stack.push(access.result);
                events.push({at,end:scan.offset,access,addr,offset});
                sites++; lastSite=step;
            } else if (op>=0x45 && op<=0x78) {
                // Integer tests and comparisons, FP comparisons and i32 ALU.
                const unary = op===0x45 || op===0x50 || (op>=0x67 && op<=0x69);
                if(stack.length<(unary?1:2))break;
                stack.pop(); if(!unary)stack.pop();
                stack.push(I32);
            } else break;
            if(sites>bases.size && lastSite>chosen && (stack.length===0 ||
                stack.length===1 && typeof stack[0]==="number" && stack[0]!==0)){
                best={stop:scan.offset,step,size:events.length,result:stack[0]??VOID};
                chosen=lastSite;
            }
        }
        if (!best)return;
        events.length=best.size;
        return {...best,events,firstOp,firstBase,rest};
    }

    emitRegion(w, region, pa, values, misses, branch, debt) {
        const {events,firstOp,firstBase,rest,stop,result}=region;
        const bases=new Map(), replace=[];
        for (const e of events){
            if(!e.access){branch(e.depth,debt+e.step-1);replace.push(e);continue;}
            const id=e.addr.base;
            let g=bases.get(id);
            if(!g){
                if (bases.size && !values.includes(I32))values.push(I32);
                g={phys:bases.size?pa+2+values.indexOf(I32):pa,extent:0,write:false};
                bases.set(id,g);
            }
            g.extent=Math.max(g.extent,e.offset+e.access.width);
            g.write ||= e.access.write;
            // Leave the original scalar memory instruction in the fast arm.
            replace.push({at:e.addr.start,end:e.addr.end,phys:g.phys});
        }
        if(firstOp===0x22)w.set(firstBase);
        w.op(2,result,2,VOID);
        for(const [base,g] of bases){
            // No walks, no calls, and no faults before committing to an arm.
            this.probe(w,base,pa+1,g.extent,g.write?WRITE:READ,misses);
            w.set(g.phys);
        }
        let from=rest;
        w.get(pa);
        for(const e of replace.filter(e=>e.at>=rest).sort((a,b)=>a.at-b.at)){
            w.copy(this.bytes,from,e.at);
            if(e.depth===undefined) w.get(e.phys);
            else w.op(0x0d).u32(e.depth+2);
            from=e.end;
        }
        w.copy(this.bytes,from,stop).op(0x0c,1,END);
        from=rest;
        w.get(firstBase);
        for(const e of events){
            w.copy(this.bytes,from,e.at);
            if(e.access)this.access(w,e.access,e.offset);
            else w.op(0x0d).u32(e.depth+1);
            from=e.end;
        }
        w.copy(this.bytes,from,stop).op(END);
        this.totals.groups++;
        this.totals.guards+=bases.size;
        this.totals.covered+=events.filter(e=>e.access).length;
        this.totals.exits+=events.filter(e=>!e.access).length;
        this.totals.multi+=Number(bases.size>1);
    }
