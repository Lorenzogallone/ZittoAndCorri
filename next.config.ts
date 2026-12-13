import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  experimental: {
    // Transizioni tra le pagine (View Transitions API): le classi e le durate
    // stanno in app/globals.css, la direzione la decide lib/nav-direction.ts.
    viewTransition: true,
    // I file FIT importati dal browser passano da una server action: con GPS,
    // cuore, cadenza, distanza e lap una corsa lunga supera il limite di 1 MB.
    // 4 MB resta sotto il tetto delle funzioni Vercel (4,5 MB).
    serverActions: {
      bodySizeLimit: "4mb",
    },
    // Cache lato client del router: tab-switch tra Home/Corse/Piano riusa il
    // segmento per 60s invece di rifare il render server + query Supabase a
    // ogni tap. revalidatePath() nelle server action invalida comunque subito.
    staleTimes: {
      dynamic: 60,
      static: 300,
    },
  },
};

export default withNextIntl(nextConfig);
