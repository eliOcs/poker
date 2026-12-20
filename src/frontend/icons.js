import { svg } from "lit";
import { PERSON_ICON } from "../shared/person-icon.js";

export const ICONS = {
  menu: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 16 16"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M1 2h14v2H1zm0 5h14v2H1zm0 5h14v2H1z" fill="currentColor" />
  </svg>`,
  close: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 16 16"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M11 3h2v2h-2zM9 5h2v2H9zM7 7h2v2H7zM9 9h2v2H9zm2 2h2v2h-2z"
      fill="currentColor"
    />
    <path
      d="M3 3h2v2H3zm2 2h2v2H5zm2 2h2v2H7zm-2 2h2v2H5zm-2 2h2v2H3z"
      fill="currentColor"
    />
  </svg>`,
  chat: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M6 2h12v2h-12zM4 4h2v2h-2zM18 4h2v2h-2zM2 6h2v16h-2zM20 6h2v12h-2zM7 11h2v2h-2zM11 11h2v2h-2zM15 11h2v2h-2zM18 18h2v2h-2zM4 20h14v2h-14z"
    />
  </svg>`,
  chatClose: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M6 2h12v2h-12zM4 4h2v2h-2zM18 4h2v2h-2zM2 6h2v16h-2zM20 6h2v12h-2zM18 18h2v2h-2zM4 20h14v2h-14zM7 7h2v2h-2zM9 9h2v2h-2zM11 11h2v2h-2zM13 13h2v2h-2zM15 15h2v2h-2zM15 7h2v2h-2zM13 9h2v2h-2zM9 13h2v2h-2zM7 15h2v2h-2z"
    />
  </svg>`,
  emote: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M22 24H10v-2h12v2Zm-12-2H8V12h2v10Zm14 0h-2V10h2v12Zm-6-2h-4v-2h4v2Zm-4-2h-2v-2h2v2Zm6 0h-2v-2h2v2ZM6 16H2v-2h4v2Zm-4-2H0V2h2v12Zm12 0h-2v-2h2v2Zm6 0h-2v-2h2v2ZM6 12H4v-2h2v2Zm4-2H6V8h4v2Zm12 0H12V8h10v2ZM6 6H4V4h2v2Zm6 0h-2V4h2v2Zm4 0h-2V2h2v4Zm-2-4H2V0h12v2Z"
    />
  </svg>`,
  mic: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M13 22h-2v-2H8v-2h8v2h-3v2Zm-5-4H6v-2h2v2Zm10 0h-2v-2h2v2ZM6 16H4v-6h2v6Zm8 0h-4v-2h4v2Zm6 0h-2v-6h2v6Zm-10-2H8V4h2v10Zm6 0h-2V4h2v10ZM14 4h-4V2h4v2Z"
    />
  </svg>`,
  pencil: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M4 20h4v2H2v-6h2v4Zm6 0H8v-2h2v2Zm2-2h-2v-2h2v2Zm-6-2H4v-2h2v2Zm8 0h-2v-2h2v2Zm-6-2H6v-2h2v2Zm8 0h-2v-2h2v2Zm-6-2H8v-2h2v2Zm8 0h-2v-2h2v2Zm-6-2h-2V8h2v2Zm4 0h-2V8h2v2Zm4 0h-2V8h2v2Zm-6-2h-2V6h2v2Zm8 0h-2V6h2v2Zm-6-2h-2V4h2v2Zm4 0h-2V4h2v2Zm-2-2h-2V2h2v2Z"
      fill="currentColor"
    />
  </svg>`,
  settings: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="18" y="2" width="2" height="2" fill="currentColor" />
    <rect x="4" y="2" width="2" height="2" fill="currentColor" />
    <rect
      x="20"
      y="22"
      width="2"
      height="2"
      transform="rotate(180 20 22)"
      fill="currentColor"
    />
    <rect
      width="2"
      height="2"
      transform="matrix(1 0 0 -1 4 22)"
      fill="currentColor"
    />
    <rect x="20" y="4" width="2" height="2" fill="currentColor" />
    <rect x="6" y="4" width="4" height="2" fill="currentColor" />
    <rect
      x="18"
      y="20"
      width="4"
      height="2"
      transform="rotate(180 18 20)"
      fill="currentColor"
    />
    <rect
      width="4"
      height="2"
      transform="matrix(1 0 0 -1 6 20)"
      fill="currentColor"
    />
    <rect x="18" y="6" width="2" height="4" fill="currentColor" />
    <rect x="4" y="6" width="2" height="4" fill="currentColor" />
    <rect
      x="20"
      y="18"
      width="2"
      height="4"
      transform="rotate(180 20 18)"
      fill="currentColor"
    />
    <rect
      width="2"
      height="4"
      transform="matrix(1 0 0 -1 4 18)"
      fill="currentColor"
    />
    <rect x="14" y="4" width="4" height="2" fill="currentColor" />
    <rect x="2" y="4" width="2" height="2" fill="currentColor" />
    <rect
      x="22"
      y="20"
      width="2"
      height="2"
      transform="rotate(180 22 20)"
      fill="currentColor"
    />
    <rect
      width="2"
      height="2"
      transform="matrix(1 0 0 -1 2 20)"
      fill="currentColor"
    />
    <rect x="8" y="2" width="2" height="4" fill="currentColor" />
    <rect
      width="2"
      height="4"
      transform="matrix(1 0 0 -1 8 22)"
      fill="currentColor"
    />
    <rect x="8" y="2" width="8" height="2" fill="currentColor" />
    <rect
      width="8"
      height="2"
      transform="matrix(1 0 0 -1 8 22)"
      fill="currentColor"
    />
    <rect x="2" y="8" width="2" height="8" fill="currentColor" />
    <rect
      x="22"
      y="16"
      width="2"
      height="8"
      transform="rotate(180 22 16)"
      fill="currentColor"
    />
    <rect x="20" y="8" width="2" height="4" fill="currentColor" />
    <rect x="10" y="8" width="4" height="2" fill="currentColor" />
    <rect x="8" y="10" width="2" height="4" fill="currentColor" />
    <rect x="10" y="14" width="4" height="2" fill="currentColor" />
    <rect x="14" y="10" width="2" height="4" fill="currentColor" />
  </svg>`,
  clock: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="8" y="5" width="8" height="2" fill="currentColor" />
    <rect x="8" y="19" width="8" height="2" fill="currentColor" />
    <rect x="6" y="7" width="2" height="2" fill="currentColor" />
    <rect x="6" y="17" width="2" height="2" fill="currentColor" />
    <rect x="16" y="7" width="2" height="2" fill="currentColor" />
    <rect x="16" y="17" width="2" height="2" fill="currentColor" />
    <rect x="4" y="9" width="2" height="8" fill="currentColor" />
    <rect x="18" y="9" width="2" height="8" fill="currentColor" />
    <rect x="4" y="2" width="2" height="2" fill="currentColor" />
    <rect x="4" y="19" width="2" height="2" fill="currentColor" />
    <rect x="18" y="19" width="2" height="2" fill="currentColor" />
    <rect x="18" y="2" width="2" height="2" fill="currentColor" />
    <rect x="2" y="4" width="2" height="2" fill="currentColor" />
    <rect x="20" y="4" width="2" height="2" fill="currentColor" />
    <rect x="11" y="9" width="2" height="4" fill="currentColor" />
    <rect x="13" y="13" width="2" height="2" fill="currentColor" />
  </svg>`,
  check: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M10 18H8v-2h2v2Zm-2-2H6v-2h2v2Zm4-2v2h-2v-2h2Zm-6 0H4v-2h2v2Zm8 0h-2v-2h2v2Zm2-2h-2v-2h2v2Zm2-2h-2V8h2v2Zm2-2h-2V6h2v2Z" />
  </svg>`,
  signIn: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 ${PERSON_ICON.size} ${PERSON_ICON.size}"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    ${PERSON_ICON.rects.map(
      ([x, y, width, height]) =>
        svg`<rect x=${x} y=${y} width=${width} height=${height} fill="currentColor" />`,
    )}
  </svg>`,
  signUp: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M6 22H4v-4h2v4Zm14-4h2v2h-2v2h-2v-2h-2v-2h2v-2h2v2ZM8 18H6v-2h2v2Zm8-2H8v-2h8v2Zm-1-4H9v-2h6v2Zm-6-2H7V4h2v6Zm8 0h-2V4h2v6Zm-2-6H9V2h6v2Z"
    />
  </svg>`,
  quickPlay: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect
      x="4"
      y="20"
      width="16"
      height="2"
      transform="rotate(-90 4 20)"
      fill="currentColor"
    />
    <rect
      x="18"
      y="20"
      width="16"
      height="2"
      transform="rotate(-90 18 20)"
      fill="currentColor"
    />
    <rect
      x="4"
      y="22"
      width="2"
      height="16"
      transform="rotate(-90 4 22)"
      fill="currentColor"
    />
    <rect
      x="4"
      y="4"
      width="2"
      height="16"
      transform="rotate(-90 4 4)"
      fill="currentColor"
    />
    <rect x="11" y="10" width="2" height="6" fill="currentColor" />
    <rect x="9" y="8" width="2" height="6" fill="currentColor" />
    <rect x="13" y="8" width="2" height="6" fill="currentColor" />
    <rect x="7" y="8" width="2" height="4" fill="currentColor" />
    <rect x="15" y="8" width="2" height="4" fill="currentColor" />
  </svg>`,
  play: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M9 5h2v2H9v10h2v2H9v2H7V3h2v2Zm4 12h-2v-2h2v2Zm2-2h-2v-2h2v2Zm2-2h-2v-2h2v2Zm-2-2h-2V9h2v2Zm-2-2h-2V7h2v2Z"
    />
  </svg>`,
  pause: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M10 20H4V4h6v16Zm8-16v16h-6V4h6Zm-4 2v12h2V6h-2ZM6 18h2V6H6v12Z"
    />
  </svg>`,
  previousStep: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M11 19H9V17H7V15H9V9H7V7H9V5H11V19ZM21 19H19V17H17V15H19V9H17V7H19V5H21V19ZM7 15H5V13H7V15ZM17 15H15V13H17V15ZM5 13H3V11H5V13ZM15 13H13V11H15V13ZM7 11H5V9H7V11ZM17 11H15V9H17V11Z"
    />
  </svg>`,
  nextStep: svg`<svg
    width="1em"
    height="1em"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M5 7H7V9H5V15H7V17H5V19H3V5H5V7ZM15 5V7H17V9H15V15H17V17H15V19H13V5H15ZM9 15H7V13H9V15ZM19 15H17V13H19V15ZM11 13H9V11H11V13ZM21 13H19V11H21V13ZM9 11H7V9H9V11ZM19 11H17V9H19V11Z"
    />
  </svg>`,
  tournament: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M9 5h7v6h6v2h-6v6H9v4H2v-2h5v-6H2v-2h7v4h5V7H9v4H2V9h5V3H2V1h7v4Z"
    />
  </svg>`,
  bot: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M11 1h2v3h-2zM4 4h16v2H4zM4 18h16v2H4zM2 6h2v12H2zm18 0h2v12h-2zM0 10h2v4H0zm22 0h2v4h-2zM7 9h3v3H7zm7 0h3v3h-3zm-6 5h8v2H8z"
    />
  </svg>`,
  help: svg`<svg
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M18 22H6V20H18V22ZM6 20H4V18H6V20ZM20 20H18V18H20V20ZM4 18H2V6H4V18ZM13 18H11V16H13V18ZM22 18H20V6H22V18ZM15 13H13V15H11V11H15V13ZM17 11H15V8H17V11ZM9 10H7V8H9V10ZM15 8H9V6H15V8ZM6 6H4V4H6V6ZM20 6H18V4H20V6ZM18 4H6V2H18V4Z"
    />
  </svg>`,
  learn: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M2 3h9v2H2zM0 19h11v2H0zM13 3h9v2h-9zm0 16h11v2H13zM11 5h2v18h-2zM0 5h2v14H0zm22 0h2v14h-2zm-7 2h5v2h-5zM4 7h5v2H4zm11 4h5v2h-5zM4 11h3v2H4zm11 4h2v2h-2zM4 15h5v2H4z"
    />
  </svg>`,
  levels: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M3 20h2v-2h2v4H1v-4h2v2Zm8 0h2V10h4v2h-2v10H9V12H7v-2h4v10Zm8 0h2v-4h2v6h-6v-6h2v4ZM5 18H3v-2h2v2Zm16-2h-2v-2h2v2ZM7 10H5V8h2v2Zm12 0h-2V8h2v2ZM9 8H7V6h2v2Zm8 0h-2V6h2v2Zm-6-2H9V4h2v2Zm4 0h-2V4h2v2Zm-2-2h-2V2h2v2Z"
    />
  </svg>`,
  cards: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M3 3h10v4h-2V5H5v10h4v2H3V3Zm6 4h12v14H9V7Zm2 2v10h8V9h-8Zm3 3h2v4h-2v-4Z"
    />
  </svg>`,
  dealerButton: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    fill-rule="evenodd"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M8 2h8v2h2v2h2v2h2v8h-2v2h-2v2h-2v2H8v-2H6v-2H4v-2H2V8h2V6h2V4h2V2Zm0 2v2H6v2H4v8h2v2h2v2h8v-2h2v-2h2V8h-2V6h-2V4H8Zm1 3h4v2h2v6h-2v2H9V7Zm2 2v6h2V9h-2Z"
    />
  </svg>`,
  plus: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M13 11h7v2h-7v7h-2v-7H4v-2h7V4h2v7Z" />
  </svg>`,
  minus: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M4 11h16v2H4z" />
  </svg>`,
  up: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M11 20h2V4h-2zm2-12h2V6h-2zm2 2h2V8h-2zm2 2h2v-2h-2zm-6-4H9V6h2z" />
    <path d="M15 10H7V8h8zm2 2H5v-2h12z" />
  </svg>`,
  down: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M13 12h6v2h-2v2h-2v2h-2v2h-2v-2H9v-2H7v-2H5v-2h6V4h2v8Z" />
  </svg>`,
  right: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M4 11v2h16v-2zm12 2v2h2v-2zm-2 2v2h2v-2zm-2 2v2h2v-2zm4-6V9h2v2z" />
    <path d="M14 15V7h2v8zm-2 2V5h2v12z" />
  </svg>`,
  left: svg`<svg
    width="1em"
    height="1em"
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path d="M20 11v2H4v-2zM8 13v2H6v-2zm2 2v2H8v-2zm2 2v2h-2v-2zm-4-6V9H6v2z" />
    <path d="M10 15V7H8v8zm2 2V5h-2v12z" />
  </svg>`,
};
