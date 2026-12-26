/** The four sample posts on the front page and the sign-in page: our own shops' pictures, with sample days and times. */
export const YES_CARDS = [
  { id: 'two-colours', title: 'Two colours, one stone', alt: 'A sapphire that is blue at one side and clear at the other, for Ceylon Gem Boutique.', day: 2, time: '17:00' },
  { id: 'good-company', title: 'Blue, with good company', alt: 'A ring with a blue stone in a halo of white ones, for Baza Boutique.', day: 4, time: '07:15' },
  { id: 'close-to-the-heart', title: 'Close to the heart', alt: 'A gold pendant with one white stone, for Maison Dor.', day: 0, time: '12:45' },
  { id: 'pink', title: 'Pink is always a good idea', alt: 'A ring with a pink stone, for Silver Boutique.', day: 5, time: '14:15' },
] as const;

export type YesCard = (typeof YES_CARDS)[number];
export const cardImage = (card: YesCard) => `/front/${card.id}.webp`;
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
