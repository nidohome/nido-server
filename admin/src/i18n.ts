// Muss als Erstes geladen werden: Texte, die beim Start feststehen, brauchen die Sprachdatei schon.
import { addWords } from '@nido/ui/lang';
import en from '../../lang/en.json';
addWords({ en });
