// SPDX-License-Identifier: MIT
/** RFC 6298 estimator with Linux's 200 ms RTO floor. */
export class TcpRto {
    static MAX_MS = 60_000;
    smoothed_rtt;
    rtt_variance;
    current = 1_000;
    sample(rtt) {
        if (this.smoothed_rtt === undefined || this.rtt_variance === undefined) {
            this.smoothed_rtt = rtt;
            this.rtt_variance = rtt / 2;
        }
        else {
            this.rtt_variance = 0.75 * this.rtt_variance + 0.25 * Math.abs(this.smoothed_rtt - rtt);
            this.smoothed_rtt = 0.875 * this.smoothed_rtt + 0.125 * rtt;
        }
        // Use Linux's 200 ms floor; RFC 6298 permits a cap of at least 60 s.
        this.current = Math.min(TcpRto.MAX_MS, Math.max(200, this.smoothed_rtt + Math.max(1, 4 * this.rtt_variance)));
    }
    backoff() {
        this.current = Math.min(TcpRto.MAX_MS, this.current * 2);
    }
    after_retransmitted_syn() {
        // RFC 6298 section 5.7: use a 3 s RTO when data transmission begins.
        this.current = 3_000;
    }
}
