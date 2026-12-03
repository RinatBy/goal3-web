FROM debian:forky-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc-mingw-w64-i686 && rm -rf /var/lib/apt/lists/*
COPY wine-probe.c /src/wine-probe.c
RUN i686-w64-mingw32-gcc -O2 -Wall -Wextra -Werror /src/wine-probe.c -o /wine-probe.exe -luser32 -lgdi32

FROM debian:forky-slim
RUN dpkg --add-architecture i386 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    wine wine64 xvfb x11-utils ffmpeg python3 tini fonts-liberation \
 && mkdir -p /tmp/wine-pe32 \
 && cd /tmp/wine-pe32 && apt-get download libwine:i386 \
 && dpkg-deb -x libwine_*.deb extracted \
 && cp -a extracted/usr/lib/i386-linux-gnu/wine/i386-windows /usr/lib/x86_64-linux-gnu/wine/ \
 && rm -rf /tmp/wine-pe32 /var/lib/apt/lists/* \
 && useradd --uid 10001 --create-home --shell /usr/sbin/nologin goal3
COPY --from=build /wine-probe.exe /opt/goal3/wine-probe.exe
COPY probe.py /opt/goal3/probe.py
USER 10001:10001
ENV DISPLAY=:99 WINEARCH=wow64 WINEPREFIX=/tmp/goal3-wine WINEDEBUG=-all \
    WINEDLLOVERRIDES=mscoree,mshtml= WINE_MONO_CACHE_DIR=/tmp/mono \
    SDL_VIDEODRIVER=windib
WORKDIR /tmp
ENTRYPOINT ["/usr/bin/tini","--","python3","/opt/goal3/probe.py"]
