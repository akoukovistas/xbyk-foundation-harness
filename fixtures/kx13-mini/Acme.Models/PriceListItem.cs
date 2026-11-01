using CMS.DataEngine;

namespace Acme.Pricing
{
    public class PriceListInfo : AbstractInfo<PriceListInfo, IPriceListInfoProvider>
    {
        public const string OBJECT_TYPE = "acme.pricelist";
    }
}
