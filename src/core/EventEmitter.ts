export class EventEmitter {
    private listeners: { [key: string]: Function[] } = {};

    on(event: string, fn: Function) {
        if (!this.listeners[event]) this.listeners[event] = [];
        this.listeners[event].push(fn);
    }

    emit(event: string, payload?: any) {
        const list = this.listeners[event];
        if (!list) return;
        for (const fn of list) fn(payload);
    }
}
