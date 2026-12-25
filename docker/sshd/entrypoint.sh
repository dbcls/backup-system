#!/bin/sh
# Prepares the keys of the development SSH server and starts it.
#
# /client is a volume that the cli container mounts as the ssh directory of
# its user. The key pair of the client stays in the volume. The host key is
# new for each container, so this script writes known_hosts at each start.
set -eu

client=/client
if [ ! -f "$client/id_ed25519" ]; then
  ssh-keygen -q -t ed25519 -N '' -C zuke-dev -f "$client/id_ed25519"
fi
ssh-keygen -A >/dev/null
printf 'sshd %s\n' "$(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)" > "$client/known_hosts"
cat > "$client/config" <<CONFIG
Host zuke-dev-sshd
  HostName sshd
  User zuke
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
  UserKnownHostsFile ~/.ssh/known_hosts
  StrictHostKeyChecking yes
  UpdateHostKeys no
CONFIG

install -d -m 700 -o zuke -g zuke /home/zuke/.ssh /home/zuke/place
install -m 600 -o zuke -g zuke "$client/id_ed25519.pub" /home/zuke/.ssh/authorized_keys

exec /usr/sbin/sshd -D -e
