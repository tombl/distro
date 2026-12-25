/* Lists the loopback interface through netlink. LIBS: -lmnl */
#include <libmnl/libmnl.h>
#include <linux/rtnetlink.h>
#include <string.h>
static int at(const struct nlattr *a, void *d) { if (mnl_attr_get_type(a) == IFLA_IFNAME && !strcmp(mnl_attr_get_str(a), "lo")) *(int *)d = 1; return MNL_CB_OK; }
static int cb(const struct nlmsghdr *h, void *d) { mnl_attr_parse(h, sizeof(struct ifinfomsg), at, d); return MNL_CB_OK; }
int main(void) { char b[8192]; struct nlmsghdr *h = mnl_nlmsg_put_header(b); h->nlmsg_type = RTM_GETLINK; h->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP; h->nlmsg_seq = 1; ((struct rtgenmsg *)mnl_nlmsg_put_extra_header(h, sizeof(struct rtgenmsg)))->rtgen_family = AF_PACKET; struct mnl_socket *s = mnl_socket_open(NETLINK_ROUTE); if (!s || mnl_socket_bind(s, 0, MNL_SOCKET_AUTOPID) < 0 || mnl_socket_sendto(s, h, h->nlmsg_len) < 0) return 1; int f = 0, n, r = 1; while (r > 0 && (n = mnl_socket_recvfrom(s, b, sizeof b)) > 0) r = mnl_cb_run(b, n, 1, mnl_socket_get_portid(s), cb, &f); return !f; }
