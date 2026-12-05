"use client";

import { Shell } from "@/components/harness/shell";
import { DeepSWESetup } from "@/components/harness/deepswe-setup";

export default function DeepSWEPage() {
  return (
    <Shell title="DeepSWE" experimentSetup>
      <section className="launcher deepswe-launcher">
        <DeepSWESetup />
      </section>
    </Shell>
  );
}
