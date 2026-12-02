// A short-lived HTTP transfer on one macOS network interface. Response bodies
// are counted in memory and discarded. Only numeric metrics go to the parent.
#include <arpa/inet.h>
#include <curl/curl.h>
#include <net/if.h>
#include <netinet/in.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

struct transfer {
    unsigned int interface_index;
    size_t received;
    size_t limit;
};

static curl_socket_t bound_socket(void *context, curlsocktype purpose,
                                  struct curl_sockaddr *address) {
    struct transfer *t = context;
    if (purpose != CURLSOCKTYPE_IPCXN ||
        (address->family != AF_INET && address->family != AF_INET6))
        return CURL_SOCKET_BAD;
    if (address->family == AF_INET) {
        uint32_t dest = ntohl(((struct sockaddr_in *)&address->addr)->sin_addr.s_addr);
        if (dest == INADDR_ANY || dest == INADDR_BROADCAST || IN_MULTICAST(dest) ||
            ((dest >> 24) == 127 && t->interface_index != if_nametoindex("lo0"))) return CURL_SOCKET_BAD;
    } else {
        const struct in6_addr *dest = &((struct sockaddr_in6 *)&address->addr)->sin6_addr;
        if (IN6_IS_ADDR_UNSPECIFIED(dest) || IN6_IS_ADDR_MULTICAST(dest) ||
            (IN6_IS_ADDR_LOOPBACK(dest) && t->interface_index != if_nametoindex("lo0"))) return CURL_SOCKET_BAD;
    }
    int fd = socket(address->family, address->socktype, address->protocol);
    if (fd < 0) return CURL_SOCKET_BAD;
    int level = address->family == AF_INET ? IPPROTO_IP : IPPROTO_IPV6;
    int option = address->family == AF_INET ? IP_BOUND_IF : IPV6_BOUND_IF;
    if (setsockopt(fd, level, option, &t->interface_index, sizeof(t->interface_index)) != 0) {
        close(fd);
        return CURL_SOCKET_BAD;
    }
    return fd;
}

static size_t count_bytes(char *unused, size_t size, size_t count, void *context) {
    (void)unused;
    struct transfer *t = context;
    if (size && count > (t->limit - t->received) / size) return 0;
    size_t length = count * size;
    t->received += length;
    return length;
}

static size_t check_headers(char *line, size_t size, size_t count, void *unused) {
    (void)unused;
    size_t length = size * count;
    const char key[] = "Content-Encoding:";
    if (length >= sizeof(key) - 1 && strncasecmp(line, key, sizeof(key) - 1) == 0) {
        const char *value = line + sizeof(key) - 1, *end = line + length;
        while (value < end && (*value == ' ' || *value == '\t')) value++;
        while (end > value && (end[-1] == '\r' || end[-1] == '\n' || end[-1] == ' ' || end[-1] == '\t')) end--;
        if (end - value != 8 || strncasecmp(value, "identity", 8) != 0) return 0;
    }
    return length;
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    int upload = strcmp(argv[1], "httpUp") == 0;
    if (!upload && strcmp(argv[1], "httpDown") != 0) return 2;
    struct transfer t = { if_nametoindex(argv[3]), 0, upload ? 65536 : 32 * 1024 * 1024 };
    if (!t.interface_index || curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) return 2;
    CURL *curl = curl_easy_init();
    if (!curl) return 2;
    struct curl_slist *headers = NULL;
    headers = curl_slist_append(headers, "Accept-Encoding: identity");
    headers = curl_slist_append(headers, "Cache-Control: no-cache, no-store");
    curl_easy_setopt(curl, CURLOPT_URL, argv[2]);
    curl_easy_setopt(curl, CURLOPT_PROTOCOLS, (long)(CURLPROTO_HTTP | CURLPROTO_HTTPS));
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 0L);
    curl_easy_setopt(curl, CURLOPT_PROXY, "");
    curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS, 5000L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, 20000L);
    curl_easy_setopt(curl, CURLOPT_OPENSOCKETFUNCTION, bound_socket);
    curl_easy_setopt(curl, CURLOPT_OPENSOCKETDATA, &t);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, count_bytes);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &t);
    curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, check_headers);
    curl_easy_setopt(curl, CURLOPT_MAXFILESIZE_LARGE, (curl_off_t)t.limit);
    size_t body_size = 4 * 1024 * 1024;
    void *body = NULL;
    if (upload) {
        body = malloc(body_size);
        if (!body) return 2;
        arc4random_buf(body, body_size);
        headers = curl_slist_append(headers, "Content-Type: application/octet-stream");
        headers = curl_slist_append(headers, "Expect:");
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body);
        curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)body_size);
    }
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
    CURLcode result = curl_easy_perform(curl);
    long status = 0;
    curl_off_t elapsed = 0, transmitted = 0, expected = -1;
    curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
    curl_easy_getinfo(curl, CURLINFO_TOTAL_TIME_T, &elapsed);
    curl_easy_getinfo(curl, CURLINFO_SIZE_UPLOAD_T, &transmitted);
    curl_easy_getinfo(curl, CURLINFO_CONTENT_LENGTH_DOWNLOAD_T, &expected);
    int ok = result == CURLE_OK && status >= 200 && status < 300 && elapsed > 0 &&
             (expected < 0 || (curl_off_t)t.received == expected) &&
             (upload ? transmitted == (curl_off_t)body_size : (t.received > 0 && status != 206));
    if (ok) {
        long long bytes = upload ? (long long)transmitted : (long long)t.received;
        printf("{\"bytes\":%lld,\"durationSeconds\":%.6f,\"mbps\":%.9f}\n",
               bytes, elapsed / 1000000.0, bytes * 8.0 / elapsed);
    } else {
        fprintf(stderr, "HTTP %ld / %s\n", status, curl_easy_strerror(result));
    }
    curl_slist_free_all(headers);
    curl_easy_cleanup(curl);
    curl_global_cleanup();
    free(body);
    return ok ? 0 : 1;
}
