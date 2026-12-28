/* One Linux restore directory move. No arbitrary paths, fallback, or privileges. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdint.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if !defined(__linux__) || !(defined(__x86_64__) || defined(__aarch64__)) || !defined(SYS_renameat2)
#error "The approved restore helper requires Linux renameat2 on AMD64 or ARM64."
#endif

enum result {
    verified = 0,
    collision = 10,
    unsupported = 11,
    rejected = 12,
    uncertain = 13
};

enum { hardened_fd = 3, review_fd = 4, preserved_fd = 5 };
struct identity {
    uintmax_t dev;
    uintmax_t ino;
};

static int parse_decimal(const char *text, uintmax_t *value) {
    size_t length = strlen(text);
    if (!length || length > 20 || (length > 1 && text[0] == '0')) return 0;
    for (size_t i = 0; i < length; ++i) {
        if (text[i] < '0' || text[i] > '9') return 0;
    }
    char *end = NULL;
    errno = 0;
    uintmax_t parsed = strtoumax(text, &end, 10);
    if (errno || !end || *end) return 0;
    *value = parsed;
    return 1;
}

static int parse_identity(char **args, struct identity *id) {
    return parse_decimal(args[0], &id->dev) &&
        parse_decimal(args[1], &id->ino) && id->ino != 0;
}

static int uuid_v4(const char *text) {
    if (strlen(text) != 36 || text[14] != '4' ||
        !strchr("89ab", text[19])) return 0;
    for (size_t i = 0; i < 36; ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (text[i] != '-') return 0;
        } else if (!((text[i] >= '0' && text[i] <= '9') ||
                     (text[i] >= 'a' && text[i] <= 'f'))) return 0;
    }
    return 1;
}

static const char *staged_root(const char *name) {
    if (!strcmp(name, "actual-server-data")) return "staged-actual";
    if (!strcmp(name, "app-state")) return "staged-app";
    if (!strcmp(name, "actual-api")) return "staged-legacy";
    return NULL;
}

static int private_directory(const struct stat *info, const struct identity *id) {
    return S_ISDIR(info->st_mode) &&
        (info->st_mode & 07777) == 0700 &&
        info->st_uid == getuid() && info->st_gid == getgid() &&
        (uintmax_t)info->st_dev == id->dev && (uintmax_t)info->st_ino == id->ino;
}

static int fd_directory(int fd, const struct identity *id) {
    struct stat info;
    return fstat(fd, &info) == 0 && private_directory(&info, id);
}

static int named_directory(int parent, const char *name, const struct identity *id) {
    struct stat info;
    return fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == 0 &&
        private_directory(&info, id);
}

static int same_device_distinct(const struct identity *a, const struct identity *b) {
    return a->dev == b->dev && a->ino != b->ino;
}

static int anchors(const struct identity *ids, const char *review, const char *preserved) {
    return same_device_distinct(&ids[0], &ids[1]) &&
        same_device_distinct(&ids[0], &ids[2]) &&
        same_device_distinct(&ids[1], &ids[2]) &&
        fd_directory(hardened_fd, &ids[0]) &&
        fd_directory(review_fd, &ids[1]) &&
        fd_directory(preserved_fd, &ids[2]) &&
        named_directory(hardened_fd, review, &ids[1]) &&
        named_directory(hardened_fd, preserved, &ids[2]);
}

static int absent(int parent, const char *name) {
    struct stat info;
    return fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == -1 && errno == ENOENT;
}

static int present(int parent, const char *name) {
    struct stat info;
    return fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == 0;
}

/* History has one fixed operation-owned destination, not a generic path.
 * Hold source and all three parent descriptors across no-replace and fsync. */
static int same_named_mount(int parent, const char *name, int fd) {
    struct statx named, held;
    return statx(parent, name, AT_SYMLINK_NOFOLLOW, STATX_MNT_ID, &named) == 0 &&
        statx(fd, "", AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW, STATX_MNT_ID, &held) == 0 &&
        (named.stx_mask & STATX_MNT_ID) && (held.stx_mask & STATX_MNT_ID) && named.stx_mnt_id == held.stx_mnt_id;
}

static int history_anchors(const struct identity *ids, const char *operation) {
    return same_device_distinct(&ids[0], &ids[1]) &&
        same_device_distinct(&ids[0], &ids[2]) &&
        same_device_distinct(&ids[1], &ids[2]) &&
        fd_directory(hardened_fd, &ids[0]) && fd_directory(review_fd, &ids[1]) &&
        fd_directory(preserved_fd, &ids[2]) &&
        named_directory(hardened_fd, ".full-restore-history", &ids[1]) &&
        named_directory(review_fd, operation, &ids[2]) &&
        same_named_mount(hardened_fd, ".full-restore-history", review_fd) &&
        same_named_mount(review_fd, operation, preserved_fd);
}

static int same_mount(int source_fd) {
    struct statx info;
    int descriptors[] = { hardened_fd, review_fd, preserved_fd, source_fd };
    uint64_t mount = 0;
    for (size_t i = 0; i < sizeof descriptors / sizeof descriptors[0]; ++i) {
        if (statx(descriptors[i], "", AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW, STATX_MNT_ID, &info) != 0 ||
            !(info.stx_mask & STATX_MNT_ID)) return 0;
        if (i == 0) mount = info.stx_mnt_id;
        else if (mount != info.stx_mnt_id) return 0;
    }
    return 1;
}

static int relocate_history(char **argv) {
    if (strcmp(argv[3], "preserved")) return rejected;
    struct identity ids[4];
    for (size_t i = 0; i < 4; ++i) if (!parse_identity(&argv[4 + 2 * i], &ids[i])) return rejected;
    char source[64];
    int length = snprintf(source, sizeof source, ".full-restore-preserved-%s", argv[2]);
    if (length < 0 || (size_t)length >= sizeof source || !history_anchors(ids, argv[2]) ||
        !same_device_distinct(&ids[0], &ids[3]) || !same_device_distinct(&ids[1], &ids[3]) ||
        !same_device_distinct(&ids[2], &ids[3]) || !named_directory(hardened_fd, source, &ids[3])) return rejected;
    int fd = openat(hardened_fd, source, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return rejected;
    int status = rejected;
    if (!fd_directory(fd, &ids[3]) || !history_anchors(ids, argv[2]) || !named_directory(hardened_fd, source, &ids[3])) goto done;
    if (!same_mount(fd) || !same_named_mount(hardened_fd, source, fd)) { status = unsupported; goto done; }
    if (syscall(SYS_renameat2, hardened_fd, source, preserved_fd, "preserved", RENAME_NOREPLACE) == -1) {
        int failure = errno;
        status = uncertain;
        if (!history_anchors(ids, argv[2]) || !fd_directory(fd, &ids[3]) || !same_mount(fd) || !same_named_mount(hardened_fd, source, fd) || !named_directory(hardened_fd, source, &ids[3])) goto done;
        if (failure == EEXIST && present(preserved_fd, "preserved")) status = collision;
        else if (failure == ENOSYS || failure == EINVAL || failure == EOPNOTSUPP || failure == EXDEV) status = unsupported;
        goto done;
    }
    int synced_from = fsync(hardened_fd), synced_to = fsync(preserved_fd);
    status = uncertain;
    if (synced_from == 0 && synced_to == 0 && history_anchors(ids, argv[2]) && fd_directory(fd, &ids[3]) &&
        same_mount(fd) && same_named_mount(preserved_fd, "preserved", fd) && absent(hardened_fd, source) &&
        named_directory(preserved_fd, "preserved", &ids[3])) status = verified;
 done:
    if (close(fd) != 0) return uncertain;
    return status;
}

int main(int argc, char **argv) {
    if (argc != 12 || !getuid() || !getgid() || geteuid() != getuid() ||
        getegid() != getgid() || !uuid_v4(argv[2])) return rejected;
    if (!strcmp(argv[1], "retire-preservation")) return relocate_history(argv);
    if (!staged_root(argv[3])) return rejected;
    int from, to;
    if (!strcmp(argv[1], "preserve")) {
        from = hardened_fd;
        to = preserved_fd;
    } else if (!strcmp(argv[1], "install")) {
        from = review_fd;
        to = hardened_fd;
    } else return rejected;

    const char *source_name = from == review_fd ? staged_root(argv[3]) : argv[3];
    struct identity ids[4];
    for (size_t i = 0; i < 4; ++i) {
        if (!parse_identity(&argv[4 + 2 * i], &ids[i])) return rejected;
    }
    char review[64], preserved[64];
    int review_size = snprintf(review, sizeof review, ".full-restore-review-%s", argv[2]);
    int preserved_size = snprintf(preserved, sizeof preserved, ".full-restore-preserved-%s", argv[2]);
    if (review_size < 0 || (size_t)review_size >= sizeof review ||
        preserved_size < 0 || (size_t)preserved_size >= sizeof preserved ||
        !anchors(ids, review, preserved) ||
        !same_device_distinct(&ids[0], &ids[3]) ||
        !same_device_distinct(&ids[1], &ids[3]) ||
        !same_device_distinct(&ids[2], &ids[3]) ||
        !named_directory(from, source_name, &ids[3])) return rejected;

    /* Only the kernel may decide whether the destination already exists. */
    if (syscall(SYS_renameat2, from, source_name, to, argv[3], RENAME_NOREPLACE) == -1) {
        int failure = errno;
        if (!anchors(ids, review, preserved) || !named_directory(from, source_name, &ids[3])) return uncertain;
        if (failure == EEXIST && present(to, argv[3])) return collision;
        if (failure == ENOSYS || failure == EINVAL || failure == EOPNOTSUPP ||
            failure == EXDEV) return unsupported;
        return uncertain;
    }

    /* A successful syscall is not a durable, verified transition by itself. */
    int synced_from = fsync(from);
    int synced_to = fsync(to);
    if (synced_from != 0 || synced_to != 0 ||
        !anchors(ids, review, preserved) || !absent(from, source_name) ||
        !named_directory(to, argv[3], &ids[3])) return uncertain;
    return verified;
}
