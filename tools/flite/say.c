/* What the robot voice's worker (web/js/ui/robot/voice.worker.js) calls in Flite: one English
   voice, text in and 16-bit samples out. Built by build.sh. */

#include <stdlib.h>
#include "flite.h"

cst_voice *register_cmu_us_rms(const char *voxdir);

static cst_voice *voice;
static cst_wave *wave;

/* Room for `size` bytes of text (UTF-8, ending in a zero), which `say` frees. */
__attribute__((export_name("room"))) char *room(int size) { return malloc(size); }

/* Makes `text` into sound and gives how many samples there are; `samples` says where. `mean`
   is the pitch in Hz (0 for the voice's own), `spread` how far it moves, `stretch` how many
   times longer than usual it takes. */
__attribute__((export_name("say"))) int say(char *text, float mean, float spread, float stretch)
{
    if (!voice) {
        flite_init();
        voice = register_cmu_us_rms(NULL);
    }
    if (wave) delete_wave(wave);
    if (mean > 0) flite_feat_set_float(voice->features, "int_f0_target_mean", mean);
    else flite_feat_remove(voice->features, "int_f0_target_mean");
    flite_feat_set_float(voice->features, "int_f0_target_stddev", spread);
    flite_feat_set_float(voice->features, "duration_stretch", stretch);
    wave = flite_text_to_wave(text, voice);
    free(text);
    return wave ? wave->num_samples : 0;
}

__attribute__((export_name("samples"))) short *samples(void) { return wave ? wave->samples : NULL; }
__attribute__((export_name("rate"))) int rate(void) { return wave ? wave->sample_rate : 0; }
