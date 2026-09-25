# Disposable "VPS" for tests and demos. Never point tests at a real server.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server nginx sudo python3 curl iproute2 ca-certificates procps \
 && rm -rf /var/lib/apt/lists/*

# Users covering each privilege mode VNM detects.
#   root    - key login           -> "root"
#   deploy  - key, NOPASSWD sudo  -> "sudo (no password)"
#   sudoer  - password, sudo with password -> "sudo (password)"
#   viewer  - password + key, no sudo -> "read-only"
RUN useradd -m -s /bin/bash deploy \
 && useradd -m -s /bin/bash sudoer \
 && useradd -m -s /bin/bash viewer \
 && echo 'sudoer:sudoer-pass' | chpasswd \
 && echo 'viewer:viewer-pass' | chpasswd \
 && echo 'deploy ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/deploy \
 && echo 'sudoer ALL=(ALL) ALL' > /etc/sudoers.d/sudoer \
 && chmod 440 /etc/sudoers.d/*

COPY keys/lab_ed25519.pub /tmp/lab.pub
RUN for u in root deploy viewer; do \
      h=$(getent passwd "$u" | cut -d: -f6); \
      mkdir -p "$h/.ssh" && cp /tmp/lab.pub "$h/.ssh/authorized_keys"; \
      chown -R "$u:$u" "$h/.ssh"; chmod 700 "$h/.ssh"; chmod 600 "$h/.ssh/authorized_keys"; \
    done \
 && mkdir -p /run/sshd \
 && sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config

# Nginx: Debian layout with sites-available/enabled, a snippet and one disabled site.
RUN rm -f /etc/nginx/sites-enabled/default
COPY nginx/sites-available/ /etc/nginx/sites-available/
COPY nginx/snippets/ /etc/nginx/snippets/
COPY www/ /var/www/
RUN cd /etc/nginx/sites-enabled \
 && for s in api.lab.test.conf app.lab.test.conf static.lab.test.conf redirect.lab.test.conf; do \
      ln -s "../sites-available/$s" "$s"; \
    done \
 && nginx -t

COPY backend.py /opt/backend.py
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 22 80
ENTRYPOINT ["/entrypoint.sh"]
