// The board this firmware is built for. espLadder has no boards of its own: the helper writes board_custom.h from the
// board definition picked in the editor (Controller Properties, Board), just before every build.
// Everything a board has (network, status LED, OLED, battery sense, I2C expanders) is optional and comes from there.
#pragma once
#include "board_custom.h"
#ifndef BOARD_ID
  #error "No board: pick or add a board in espLadder (Controller Properties, Board), then build from there"
#endif
#ifndef BOARD_NET_WIFI
  #define BOARD_NET_WIFI 0
#endif
#ifndef BOARD_NET_ETH
  #define BOARD_NET_ETH 0
#endif
#ifndef BOARD_HAS_OLED
  #define BOARD_HAS_OLED 0
#endif
#ifndef BOARD_EXP_COUNT
  #define BOARD_EXP_COUNT 0
#endif
#define BOARD_HAS_NET (BOARD_NET_WIFI || BOARD_NET_ETH)
