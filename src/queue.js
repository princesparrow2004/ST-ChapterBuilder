export class SerialQueue {
    #items = [];
    #running = false;
    #closed = false;
    #activeItem = null;

    get size() { return this.#items.length + (this.#running ? 1 : 0); }

    enqueue(task, { key = null } = {}) {
        if (this.#closed) return Promise.reject(new Error('Queue is closed.'));
        return new Promise((resolve, reject) => {
            if (key && this.#activeItem?.key === key) {
                this.#activeItem.waiters.push({ resolve, reject });
                return;
            }
            if (key) {
                const duplicate = this.#items.find(item => item.key === key);
                if (duplicate) {
                    duplicate.waiters.push({ resolve, reject });
                    return;
                }
            }
            this.#items.push({ task, key, waiters: [{ resolve, reject }] });
            this.#drain();
        });
    }

    async #drain() {
        if (this.#running || this.#closed) return;
        this.#running = true;
        while (this.#items.length && !this.#closed) {
            const item = this.#items.shift();
            this.#activeItem = item;
            try {
                const value = await item.task();
                for (const waiter of item.waiters) waiter.resolve(value);
            } catch (error) {
                for (const waiter of item.waiters) waiter.reject(error);
            } finally {
                this.#activeItem = null;
            }
        }
        this.#running = false;
    }

    clear(reason = new Error('Queue cleared.')) {
        const pending = this.#items.splice(0);
        for (const item of pending) for (const waiter of item.waiters) waiter.reject(reason);
    }

    close() {
        this.#closed = true;
        this.clear(new Error('Queue closed.'));
    }
}
