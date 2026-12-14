# Hollowmere

Hollowmere is a local Wi-Fi Werewolf game for 5–16 players. Give each player a phone or browser tab for their own character sheet, night actions, nominations, and verdicts. The host can take a seat or facilitate. A separate public screen works on a TV or another computer.

## Host on a PC

1. Install the current [Node.js LTS](https://nodejs.org/) and double-click `start.bat`. On other systems, run `npm ci --omit=dev` and `npm start` in this folder. The first install requires internet access.
2. Open `http://localhost:3002/` and choose **Host a game**. Uncheck **Take a seat as a player** if you want to facilitate without a role.
3. Put devices on the same Wi-Fi. Share the lobby’s QR code or invite link, or use the **Player join page** printed in the terminal and share the room code. Use **Open TV view** for a shared display.

Keep the server window open during play. If the PC lists several addresses, choose the address for the network the group shares in the invite card. If players cannot reach the server, allow Node.js through the firewall on the private network and check whether your guest Wi-Fi isolates devices. To control the game from a phone while the server runs on a PC, open the Wi-Fi link on the phone before creating the lobby, or use **Hand off host controls** after joining from the phone.

Port `3002` is the default. Set the `PORT` environment variable before starting to change it. Press Ctrl+C in the server window to stop hosting.

## Host the server on Android

1. Install [Termux from F-Droid](https://f-droid.org/en/packages/com.termux/). Copy the Hollowmere project folder to the phone’s Downloads folder. Copy the source files, including `package.json`, `package-lock.json`, and `public/`. You can leave out `node_modules` and `data`.
2. In Termux, run `termux-setup-storage` and grant storage access. Copy the project into Termux’s home directory before installing. Substitute the actual Downloads folder name if it differs from `hollowmere`.

   ```sh
   pkg update
   pkg install nodejs-lts npm
   cp -r ~/storage/downloads/hollowmere ~/hollowmere
   cd ~/hollowmere
   npm ci --omit=dev
   npm start
   ```

3. Open the printed **Hollowmere on Wi-Fi** address in the host phone’s browser. If Termux cannot list the address, find it in Android’s Wi-Fi settings and use `http://PHONE-IP:3002/`. Create the lobby and share its invite. Keep Termux running while you play.

For later sessions, use `cd ~/hollowmere && npm start`. iPhone and iPad players can join, play, and manage a room in Safari with the server running on a PC or Android phone.

## How the game plays

- **Night.** Everyone receives a secret role. Wolves vote for prey and can message other wolves. With exactly five players, the Seer receives one private clue if they survive the first night. It names two living suspects, exactly one of whom is a Werewolf. With six or more players, the Seer can check an allegiance every night. The Warden appears with 6 or more players and can protect someone. The Tracker appears with 9 or more and can follow a visit.
- **Discussion and nominations.** Talk in person or use HOA Chat. A living player who receives votes from more than half of the living village goes to trial. You can change your own choice until the phase ends.
- **Defense and verdict.** The accused has the floor. The other living players choose to exile, spare, or abstain. Exile must get more votes than spare. A tie spares the accused. Fallen players can watch, and their roles become public.
- **Winning.** The Village wins when all wolves are gone. The Pack wins when it matches or outnumbers the remaining Village. If neither side prevails after the twelfth day, the game ends in a draw.

The host can set phase lengths before dealing, pause the clock, or end a phase early. Pausing the timer still allows players to act. Reopen the same room in the same browser and at the same server address to resume your seat. If the host goes offline, any seated player can take the controls. Rematches keep the room code and roster, with a fresh shuffle when the host starts.

Rooms are saved in `data/rooms/`. If the server goes down and a timer expires, that phase settles after restart and the next phase starts with its full timer. Paused timers stay paused. Use the screen link on shared displays to keep living roles and private chat off the TV.

Run `npm test` for the rules and multiplayer integration tests. See the [changelog](CHANGELOG.md) for releases.

Hollowmere takes inspiration from the night, discussion, and trial flow of [Town of Salem](https://www.townofsalem.io/gameplay/).
