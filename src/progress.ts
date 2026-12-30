const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** A status line on stderr, so stdout only ever holds the report. Silent when stderr is not a terminal. */
export class Progress {
    private timer: NodeJS.Timeout | undefined;
    private frame = 0;
    private message = '';

    constructor(private readonly enabled = process.stderr.isTTY === true && !process.env.CI) {}

    update = (message: string): void => {
        this.message = message;
        if (!this.enabled || this.timer) return;
        this.timer = setInterval(() => {
            process.stderr.write(`\r\u001b[K${FRAMES[this.frame++ % FRAMES.length]} ${this.message}`);
        }, 80);
        this.timer.unref();
    };

    stop(): void {
        if (!this.timer) return;
        clearInterval(this.timer);
        this.timer = undefined;
        process.stderr.write('\r\u001b[K');
    }
}
