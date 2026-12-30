/** An error the user can act on. The CLI prints the message and hint without a stack trace. */
export class RepoChurnError extends Error {
    readonly hint: string | undefined;

    constructor(message: string, hint?: string) {
        super(message);
        this.name = 'RepoChurnError';
        this.hint = hint;
    }
}
