/**
 * Commands that only ask where things stand. They cost nothing of the budget and are answered also
 * when it is used up. Here, and not in the daemon, because the commands that read a run need this
 * and no browser: importing the daemon for it costs a toolchain lookup at every `tasks` and `pending`.
 */
export const isFreeCommand = (command: string): boolean => ["status", "find", "tools", "wait", "state"].includes(command);
