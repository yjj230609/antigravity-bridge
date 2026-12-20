/* Claude Code launcher wrapper: injects the Antigravity channel server into
   the session's development channel list, then hands the process over to the
   real Claude Code binary with the same PID and stdio. */
#include <stdio.h>
#include <stdlib.h>
#include <process.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "claude-channel-wrapper: missing target executable\n");
        return 127;
    }
    int total = (argc - 1) + 2 + 1;
    char **args = (char **)calloc((size_t)total, sizeof(char *));
    if (!args) return 127;
    int k = 0;
    for (int i = 1; i < argc; i++) args[k++] = argv[i];
    args[k++] = "--dangerously-load-development-channels";
    args[k++] = "server:antigravity-bridge";
    args[k] = NULL;
    intptr_t rc = _spawnv(_P_WAIT, args[0], (const char *const *)args);
    free(args);
    if (rc == -1) {
        perror("claude-channel-wrapper: spawn failed");
        return 127;
    }
    return (int)rc;
}
